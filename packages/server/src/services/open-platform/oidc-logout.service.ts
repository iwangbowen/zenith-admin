/**
 * OIDC RP-Initiated Logout 与 Back-Channel Logout 服务。
 */
import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { config } from '../../config';
import { db } from '../../db';
import {
  oauth2Clients,
  oauth2TokenFamilies,
  oidcBackchannelLogoutDeliveries,
  type OidcBackchannelLogoutDeliveryRow,
} from '../../db/schema';
import { httpPost } from '../../lib/http-client';
import logger from '../../lib/logger';
import redis from '../../lib/redis';
import { requireRow } from '../../lib/db-assert';
import { registerOidcLogoutHandler } from '../../lib/ports/oidc-logout-port';
import { signJwt, verifyJwt } from './oidc-signing-key.service';

interface LogoutTicketPayload {
  clientId: string;
  postLogoutRedirectUri: string | null;
  state: string | null;
  sub: string | null;
  sid: string | null;
}

const LOGOUT_TICKET_TTL_SECONDS = 300;
const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

function logoutTicketKey(ticket: string): string {
  return `${config.redis.keyPrefix}oidc:logout:${ticket}`;
}

function appendQuery(url: string, params: Record<string, string | null | undefined>): string {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') target.searchParams.set(key, value);
  }
  return target.toString();
}

export async function createOidcLogoutRedirect(params: {
  clientId?: string | null;
  postLogoutRedirectUri?: string | null;
  state?: string | null;
  idTokenHint?: string | null;
}): Promise<{ redirectUrl: string; ticket: string }> {
  let clientId = params.clientId?.trim() || '';
  let sub: string | null = null;
  let sid: string | null = null;

  if (params.idTokenHint?.trim()) {
    try {
      const payload = await verifyJwt(params.idTokenHint.trim());
      if (!clientId && typeof payload.aud === 'string') clientId = payload.aud;
      sub = typeof payload.sub === 'string' ? payload.sub : null;
      sid = typeof payload.sid === 'string' ? payload.sid : null;
    } catch {
      throw new HTTPException(400, { message: 'id_token_hint 无效' });
    }
  }
  if (!clientId) throw new HTTPException(400, { message: '缺少 client_id 或有效的 id_token_hint' });

  const [client] = await db.select().from(oauth2Clients).where(eq(oauth2Clients.clientId, clientId)).limit(1);
  requireRow(client, '应用不存在', 400);
  if (client.status !== 'enabled') throw new HTTPException(400, { message: '应用已禁用' });

  const postLogoutRedirectUri = params.postLogoutRedirectUri?.trim() || null;
  if (postLogoutRedirectUri && !(client.postLogoutRedirectUris ?? []).includes(postLogoutRedirectUri)) {
    throw new HTTPException(400, { message: 'post_logout_redirect_uri 不在允许列表中' });
  }

  const ticket = crypto.randomBytes(24).toString('hex');
  const payload: LogoutTicketPayload = {
    clientId,
    postLogoutRedirectUri,
    state: params.state?.trim() || null,
    sub,
    sid,
  };
  await redis.set(logoutTicketKey(ticket), JSON.stringify(payload), 'EX', LOGOUT_TICKET_TTL_SECONDS);
  const redirectUrl = appendQuery(`${config.frontendBaseUrl}/oauth2/logout`, { ticket });
  return { redirectUrl, ticket };
}

export async function completeOidcLogout(ticket: string): Promise<{ redirectUrl: string }> {
  const raw = await redis.getdel(logoutTicketKey(ticket));
  if (!raw) throw new HTTPException(400, { message: '登出请求无效或已过期' });
  const payload = JSON.parse(raw) as LogoutTicketPayload;
  if (!payload.postLogoutRedirectUri) {
    return { redirectUrl: `${config.frontendBaseUrl}/login` };
  }
  return {
    redirectUrl: appendQuery(payload.postLogoutRedirectUri, {
      state: payload.state,
    }),
  };
}

const BACKCHANNEL_BATCH_SIZE = 20;
const BACKCHANNEL_MAX_ATTEMPTS = 5;
const BACKCHANNEL_BASE_RETRY_MS = 30_000;
const BACKCHANNEL_MAX_RETRY_MS = 60 * 60_000;

function truncateError(message: string): string {
  return message.length > 500 ? message.slice(0, 500) : message;
}

function retryDelayMs(attempts: number): number {
  return Math.min(BACKCHANNEL_MAX_RETRY_MS, BACKCHANNEL_BASE_RETRY_MS * 2 ** Math.max(0, attempts - 1));
}

async function claimDueBackchannelDeliveries(limit = BACKCHANNEL_BATCH_SIZE) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const rows = await tx
      .select()
      .from(oidcBackchannelLogoutDeliveries)
      .where(
        and(
          inArray(oidcBackchannelLogoutDeliveries.status, ['pending', 'retrying']),
          lte(oidcBackchannelLogoutDeliveries.nextRetryAt, now),
          or(isNull(oidcBackchannelLogoutDeliveries.lockedUntil), lt(oidcBackchannelLogoutDeliveries.lockedUntil, now)),
        ),
      )
      .orderBy(asc(oidcBackchannelLogoutDeliveries.nextRetryAt), asc(oidcBackchannelLogoutDeliveries.id))
      .limit(limit)
      .for('no key update', { skipLocked: true });
    if (rows.length === 0) return [];
    await tx
      .update(oidcBackchannelLogoutDeliveries)
      .set({ lockedUntil: new Date(now.getTime() + config.oidc.backchannelTimeoutMs + 30_000) })
      .where(
        inArray(
          oidcBackchannelLogoutDeliveries.id,
          rows.map((row) => row.id),
        ),
      );
    return rows;
  });
}

async function deliverBackchannelRow(
  row: OidcBackchannelLogoutDeliveryRow,
  summary: { delivered: number; retrying: number; failed: number },
): Promise<void> {
  try {
    const [client] = await db
      .select({
        status: oauth2Clients.status,
        backchannelLogoutUri: oauth2Clients.backchannelLogoutUri,
      })
      .from(oauth2Clients)
      .where(eq(oauth2Clients.clientId, row.clientId))
      .limit(1);
    if (!client || client.status !== 'enabled' || !client.backchannelLogoutUri) {
      throw new Error('客户端不存在、已禁用或未配置 Back-Channel Logout URL');
    }
    const now = Math.floor(Date.now() / 1000);
    const logoutToken = await signJwt({
      iss: config.oidc.issuer,
      aud: row.clientId,
      iat: now,
      exp: now + 120,
      jti: crypto.randomUUID(),
      events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
      sid: row.sessionId,
      sub: String(row.userId),
    });
    const body = new URLSearchParams({ logout_token: logoutToken }).toString();
    const response = await httpPost(client.backchannelLogoutUri, body, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      timeout: config.oidc.backchannelTimeoutMs,
      retries: 0,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await db
      .update(oidcBackchannelLogoutDeliveries)
      .set({
        status: 'success',
        attempts: row.attempts + 1,
        deliveredAt: new Date(),
        lockedUntil: null,
        lastError: null,
      })
      .where(eq(oidcBackchannelLogoutDeliveries.id, row.id));
    summary.delivered += 1;
  } catch (err) {
    const attempts = row.attempts + 1;
    const message = err instanceof Error ? err.message : String(err);
    const finalFailure = attempts >= row.maxAttempts;
    await db
      .update(oidcBackchannelLogoutDeliveries)
      .set({
        status: finalFailure ? 'failed' : 'retrying',
        attempts,
        lockedUntil: null,
        lastError: truncateError(message),
        nextRetryAt: new Date(Date.now() + retryDelayMs(attempts)),
      })
      .where(eq(oidcBackchannelLogoutDeliveries.id, row.id));
    if (finalFailure) summary.failed += 1;
    else summary.retrying += 1;
    logger.warn(
      `[OIDC] Back-Channel Logout 投递失败 client=${row.clientId} attempt=${attempts}/${row.maxAttempts}: ${message}`,
    );
  }
}

/** 消费当前到期投递任务：即时调用与系统定时任务共用；失败按指数退避重试 */
export async function drainOidcBackchannelLogoutDeliveries(): Promise<{
  delivered: number;
  retrying: number;
  failed: number;
}> {
  const summary = { delivered: 0, retrying: 0, failed: 0 };
  for (let batch = 0; batch < 10; batch += 1) {
    const rows = await claimDueBackchannelDeliveries();
    if (rows.length === 0) break;
    await Promise.all(rows.map((row) => deliverBackchannelRow(row, summary)));
  }
  return summary;
}

/** 为本次 SSO 会话涉及的客户端登记 Back-Channel Logout 持久化投递并立即尝试发送 */
export async function notifyBackchannelLogout(params: { userId: number; sessionId?: string | null }): Promise<void> {
  if (!params.sessionId) return;
  const rows = await db
    .selectDistinct({
      clientId: oauth2Clients.clientId,
      backchannelLogoutUri: oauth2Clients.backchannelLogoutUri,
    })
    .from(oauth2TokenFamilies)
    .innerJoin(oauth2Clients, eq(oauth2TokenFamilies.clientId, oauth2Clients.clientId))
    .where(
      and(
        eq(oauth2TokenFamilies.userId, params.userId),
        eq(oauth2TokenFamilies.sessionId, params.sessionId),
        eq(oauth2Clients.status, 'enabled'),
      ),
    );

  const targets = rows.filter(
    (row): row is { clientId: string; backchannelLogoutUri: string } =>
      typeof row.backchannelLogoutUri === 'string' && row.backchannelLogoutUri.length > 0,
  );
  if (targets.length === 0) return;
  await db
    .insert(oidcBackchannelLogoutDeliveries)
    .values(
      targets.map((target) => ({
        clientId: target.clientId,
        userId: params.userId,
        sessionId: params.sessionId!,
        maxAttempts: BACKCHANNEL_MAX_ATTEMPTS,
      })),
    )
    .onConflictDoNothing();
  await drainOidcBackchannelLogoutDeliveries();
}

registerOidcLogoutHandler((event) => notifyBackchannelLogout(event));
