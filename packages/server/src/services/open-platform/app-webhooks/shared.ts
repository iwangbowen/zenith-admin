/** Webhook 共享常量、订阅策略与作用域、签名与掩码（原 app-webhooks.service.ts）。 */
import { db } from '../../../db';
import { appWebhookSubscriptions, appWebhookDeliveries, oauth2Clients, AppWebhookSubscriptionRow, AppWebhookDeliveryRow } from '../../../db/schema';
import { currentUser } from '../../../lib/context';
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../../lib/datetime';
import { requireFirstRow } from '../../../lib/db-assert';
import { getCreateTenantId, exactTenantCondition } from '../../../lib/tenant';
import { updateSubscription } from './subscriptions';
import { DRIVE_OPEN_EVENTS } from '@zenith/shared/drive';
import { PAYMENT_WEBHOOK_EVENTS } from '@zenith/shared/open-platform';
import { eq, and, inArray, isNotNull, sql, arrayContained, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomBytes, createHmac } from 'node:crypto';

export const TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BODY_BYTES = 4096;
export const PENDING_RECOVERY_AFTER_MS = 2 * 60_000;
export const RETRY_CONCURRENCY = 10;

export const WEBHOOK_OVERDUE_GRACE_MS = 10 * 60_000;

export const SENSITIVE_WEBHOOK_EVENTS = new Set<string>([...PAYMENT_WEBHOOK_EVENTS, ...DRIVE_OPEN_EVENTS]);

export type AppWebhookDomain = 'all' | 'payment';

export function currentTenantId(): number | null {
  return getCreateTenantId(currentUser());
}

export function isSensitiveWebhookEvent(eventType: string): boolean {
  return SENSITIVE_WEBHOOK_EVENTS.has(eventType);
}

export function assertCustomHeaders(headers: Record<string, string> | null | undefined): void {
  for (const [key, value] of Object.entries(headers ?? {})) {
    const normalized = key.trim().toLowerCase();
    if (normalized === 'content-type' || normalized.startsWith('x-zenith-')) {
      throw new HTTPException(400, { message: `自定义请求头不能覆盖保留头：${key}` });
    }
    // HTTP 头值仅允许可见 ASCII：非 ASCII 值会在投递时被底层客户端以 ByteString 错误拒绝并空耗重试阶梯
    if (!/^[\t\x20-\x7e]*$/.test(value)) {
      throw new HTTPException(400, { message: `自定义请求头值仅允许可见 ASCII 字符：${key}` });
    }
  }
}

export function assertSubscriptionPolicy(input: {
  events: readonly string[];
  signMode: 'hmacSha256' | 'none';
  hasSecret: boolean;
  headers?: Record<string, string> | null;
}): void {
  assertCustomHeaders(input.headers);
  if (input.events.some(isSensitiveWebhookEvent) && input.signMode !== 'hmacSha256') {
    throw new HTTPException(400, { message: '支付、退款与网盘事件必须使用 HMAC-SHA256 签名' });
  }
  if (input.signMode === 'hmacSha256' && !input.hasSecret) {
    throw new HTTPException(400, { message: 'HMAC 签名密钥不可用，请先重置 Webhook 密钥' });
  }
}

export function clientTenantScope(tenantId: number | null): SQL {
  return exactTenantCondition(oauth2Clients.tenantId, tenantId);
}

export function subscriptionDomainScope(domain: AppWebhookDomain): SQL | undefined {
  if (domain !== 'payment') return undefined;
  return and(
    sql`cardinality(${appWebhookSubscriptions.events}) > 0`,
    arrayContained(appWebhookSubscriptions.events, [...PAYMENT_WEBHOOK_EVENTS]),
  );
}

export function assertDomainEvents(events: readonly string[], domain: AppWebhookDomain): void {
  if (domain !== 'payment') return;
  if (events.length === 0 || events.some((event) => !PAYMENT_EVENT_SET.has(event))) {
    throw new HTTPException(400, { message: '支付中心 Webhook 必须显式选择支付或退款事件' });
  }
}

export const PAYMENT_EVENT_SET = new Set<string>(PAYMENT_WEBHOOK_EVENTS);

export function externalSubscriptionScope(tenantId: number | null, domain: AppWebhookDomain = 'all'): SQL {
  const clientIds = db
    .select({ clientId: oauth2Clients.clientId })
    .from(oauth2Clients)
    .where(clientTenantScope(tenantId));
  return and(
    exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId),
    eq(appWebhookSubscriptions.internal, false),
    isNotNull(appWebhookSubscriptions.clientId),
    inArray(appWebhookSubscriptions.clientId, clientIds),
    subscriptionDomainScope(domain),
  )!;
}

export function externalDeliveryScope(tenantId: number | null, domain: AppWebhookDomain = 'all'): SQL {
  const subscriptionIds = db
    .select({ id: appWebhookSubscriptions.id })
    .from(appWebhookSubscriptions)
    .where(externalSubscriptionScope(tenantId, domain));
  return and(
    exactTenantCondition(appWebhookDeliveries.tenantId, tenantId),
    inArray(appWebhookDeliveries.subscriptionId, subscriptionIds),
  )!;
}

/** 可订阅的事件类型元数据（供订阅界面选择） */

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('hex')}`;
}

export function sign(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// ─── 映射 ─────────────────────────────────────────────────────────────────────

export const SECRET_MASK = '••••••••';
export const SENSITIVE_HEADER_PATTERN = /(authorization|api[_-]?key|secret|token|signature|password|passwd)/i;

/** 自定义头中疑似凭据的值不回显明文；更新时以掩码原样回传表示「保持不变」（见 updateSubscription 合并） */
export function maskSensitiveHeaders(headers: Record<string, string> | null): Record<string, string> | null {
  if (!headers) return null;
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, SENSITIVE_HEADER_PATTERN.test(key) ? SECRET_MASK : value]));
}

export function restoreMaskedHeaders(
  incoming: Record<string, string>,
  existing: Record<string, string> | null,
): Record<string, string> {
  return Object.fromEntries(Object.entries(incoming).map(([key, value]) => [
    key,
    value === SECRET_MASK && existing?.[key] !== undefined ? existing[key] : value,
  ]));
}

export function mapSubscription(row: AppWebhookSubscriptionRow) {
  return {
    id: row.id,
    clientId: row.clientId,
    tenantId: row.tenantId ?? null,
    name: row.name,
    url: row.url,
    signMode: row.signMode as 'hmacSha256' | 'none',
    events: row.events ?? [],
    headers: maskSensitiveHeaders(row.headers ?? null),
    status: row.status,
    hasSecret: Boolean(row.secretEncrypted),
    secretMasked: row.secretEncrypted ? '••••••••' : null,
    lastDeliveryAt: formatNullableDateTime(row.lastDeliveryAt),
    consecutiveFailures: row.consecutiveFailures,
    autoDisabledAt: formatNullableDateTime(row.autoDisabledAt),
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    ...formatTimestamps(row),
  };
}

export function mapDelivery(row: AppWebhookDeliveryRow) {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    clientId: row.clientId,
    tenantId: row.tenantId ?? null,
    eventType: row.eventType,
    eventId: row.eventId,
    status: row.status as 'pending' | 'success' | 'failed' | 'retrying',
    attempt: row.attempt,
    requestUrl: row.requestUrl ?? null,
    responseStatus: row.responseStatus ?? null,
    responseBody: row.responseBody ?? null,
    errorMessage: row.errorMessage ?? null,
    durationMs: row.durationMs ?? null,
    nextRetryAt: formatNullableDateTime(row.nextRetryAt),
    finishedAt: formatNullableDateTime(row.finishedAt),
    createdAt: formatDateTime(row.createdAt),
  };
}

export async function ensureAppExists(clientId: string, tenantId: number | null) {
  return requireFirstRow(
    db
      .select({ id: oauth2Clients.id, tenantId: oauth2Clients.tenantId })
      .from(oauth2Clients)
      .where(and(eq(oauth2Clients.clientId, clientId), clientTenantScope(tenantId)))
      .limit(1),
    '指定的应用（AppKey）不存在', 400,
  );
}

export async function getExternalSubscriptionRow(
  id: number,
  tenantId = currentTenantId(),
  domain: AppWebhookDomain = 'all',
): Promise<AppWebhookSubscriptionRow> {
  return requireFirstRow(
    db
      .select()
      .from(appWebhookSubscriptions)
      .where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(tenantId, domain)))
      .limit(1),
    'Webhook 订阅不存在',
  );
}

export async function getExternalDeliveryRow(
  id: number,
  tenantId = currentTenantId(),
  domain: AppWebhookDomain = 'all',
): Promise<AppWebhookDeliveryRow> {
  return requireFirstRow(
    db
      .select()
      .from(appWebhookDeliveries)
      .where(and(eq(appWebhookDeliveries.id, id), externalDeliveryScope(tenantId, domain)))
      .limit(1),
    '投递记录不存在',
  );
}

// ─── 订阅 CRUD ────────────────────────────────────────────────────────────────

