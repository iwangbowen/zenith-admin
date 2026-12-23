import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../../db';
import { oauth2Clients, openApiCallLogs } from '../../db/schema';
import type { NewOpenApiCallLog } from '../../db/schema';
import { decryptField } from '../../lib/encryption';
import logger from '../../lib/logger';
import redis from '../../lib/redis';
import { config } from '../../config';
import { wakeEventConsumers } from '../../lib/domain-events';
import { publishOpenEventInTx } from './open-events.service';

export interface OpenApiAppContext {
  id: number;
  tenantId: number | null;
  clientId: string;
  name: string;
  allowedScopes: string[];
  ratePlanId: number | null;
  signEnabled: boolean;
  ipAllowlist: string[];
  status: 'enabled' | 'disabled';
  environment: 'production' | 'sandbox';
  reviewStatus: 'draft' | 'pending' | 'approved' | 'rejected';
  /** 当前密钥与宽限期内的上一版本密钥 */
  signingSecrets: string[];
}

/**
 * 应用上下文短TTL缓存：网关每请求查库+解密密钥的放大点在此收敛。
 * 仅缓存命中项；应用写路径（更新/删除/轮换/审核）同进程内主动失效，
 * 跨进程副本最长滞后 TTL 秒（窗口内以旧 allowedScopes/状态为准，业务可接受）。
 */
const APP_CONTEXT_CACHE_TTL_MS = 10_000;
const APP_CONTEXT_CACHE_MAX = 10_000;
const appContextCache = new Map<string, { ctx: OpenApiAppContext; expiresAt: number }>();

export function invalidateOpenApiAppCache(clientId?: string): void {
  if (clientId) appContextCache.delete(clientId);
  else appContextCache.clear();
}

/** 按 AppKey（clientId）解析开放 API 应用上下文 */
export async function getOpenApiApp(clientId: string): Promise<OpenApiAppContext | null> {
  const cached = appContextCache.get(clientId);
  if (cached && cached.expiresAt > Date.now()) return cached.ctx;
  if (cached) appContextCache.delete(clientId);
  const [row] = await db
    .select({
      id: oauth2Clients.id,
      tenantId: oauth2Clients.tenantId,
      clientId: oauth2Clients.clientId,
      name: oauth2Clients.name,
      allowedScopes: oauth2Clients.allowedScopes,
      ratePlanId: oauth2Clients.ratePlanId,
      signEnabled: oauth2Clients.signEnabled,
      ipAllowlist: oauth2Clients.ipAllowlist,
      status: oauth2Clients.status,
      enc: oauth2Clients.clientSecretEncrypted,
      previousEnc: oauth2Clients.previousClientSecretEncrypted,
      previousExpiresAt: oauth2Clients.previousSecretExpiresAt,
      environment: oauth2Clients.environment,
      reviewStatus: oauth2Clients.reviewStatus,
    })
    .from(oauth2Clients)
    .where(eq(oauth2Clients.clientId, clientId))
    .limit(1);
  if (!row) return null;
  const ctx: OpenApiAppContext = {
    id: row.id,
    tenantId: row.tenantId ?? null,
    clientId: row.clientId,
    name: row.name,
    allowedScopes: row.allowedScopes ?? [],
    ratePlanId: row.ratePlanId ?? null,
    signEnabled: row.signEnabled,
    ipAllowlist: row.ipAllowlist ?? [],
    status: row.status,
    environment: row.environment,
    reviewStatus: row.reviewStatus,
    signingSecrets: [
      row.enc ? decryptField(row.enc) : null,
      row.previousEnc && row.previousExpiresAt && row.previousExpiresAt > new Date()
        ? decryptField(row.previousEnc)
        : null,
    ].filter((secret): secret is string => Boolean(secret)),
  };
  if (appContextCache.size >= APP_CONTEXT_CACHE_MAX) appContextCache.clear();
  appContextCache.set(clientId, { ctx, expiresAt: Date.now() + APP_CONTEXT_CACHE_TTL_MS });
  return ctx;
}

/**
 * 网关自发事件（配额超限 / Scope 拒绝 / 调用失败）走持久化领域事件：
 *与配额预警同一条 durable 管线落 outbox，由消费者准备投递，进程崩溃不丢事件。
 * fire-and-forget：失败仅记日志，绝不阻塞主请求。
 */
export function emitOpenAppEvent(app: OpenApiAppContext, type: string, data: Record<string, unknown>): void {
  void (async () => {
    try {
      // 高频失败事件按「应用+类型+分钟」节流：持久化写 outbox + 咨询锁串行，403 洪泛下先合并
      if (type === 'app.scope.denied' || type === 'app.call.failed') {
        const minute = String(Math.floor(Date.now() / 60_000));
        const gateKey = `${config.redis.keyPrefix}opengw-event:${type}:${app.clientId}:${minute}`;
        const acquired = await redis.set(gateKey, '1', 'EX', 60, 'NX');
        if (acquired === null) return;
      }
      await db.transaction(async (tx) => {
        await publishOpenEventInTx(tx, {
          type,
          clientId: app.clientId,
          tenantId: app.tenantId,
          businessKey: `gateway:${type}:${app.clientId}:${randomUUID()}`,
          orderingKey: `application:${app.clientId}`,
          subjects: [{ type: 'open-platform.app', key: String(app.id), role: 'primary' }],
          data,
        });
      });
      await wakeEventConsumers();
    } catch (err) {
      logger.warn('[open-gateway] durable app event publish failed', { type, clientId: app.clientId, err });
    }
  })();
}

/** 写入一条开放 API 调用日志（失败静默，不影响主流程） */
export async function recordOpenApiCall(log: NewOpenApiCallLog): Promise<void> {
  try {
    await db.insert(openApiCallLogs).values(log);
  } catch {
    /* 计量失败不影响业务请求 */
  }
}
