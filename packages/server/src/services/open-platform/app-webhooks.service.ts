import { listOrderBy } from '../../lib/list-order';
import type { QueryOutputOf } from '@zenith/shared/core';
import { appWebhookContract } from '@zenith/shared/open-platform';
import { randomBytes, createHmac, randomUUID } from 'node:crypto';
import { listRows } from '../../lib/list-query';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { eq, and, or, desc, gt, gte, inArray, isNotNull, isNull, lt, lte, sql, arrayContained, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { appWebhookSubscriptions, appWebhookDeliveries, appWebhookAttempts, cmsOpenAppGrants, oauth2Clients, users } from '../../db/schema';
import type { AppWebhookSubscriptionRow, AppWebhookDeliveryRow } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { encryptField, decryptField } from '../../lib/encryption';
import { httpPost, type HttpResponse } from '../../lib/http-client';
import logger from '../../lib/logger';
import { mapWithConcurrency, createConcurrencyLimiter } from '../../lib/concurrency';
import { OPEN_WEBHOOK_SIGNATURE_HEADER, OPEN_WEBHOOK_RETRY_STAGES_MINUTES, OPEN_WEBHOOK_EVENTS, OPEN_WEBHOOK_EVENT_LABELS, PAYMENT_WEBHOOK_EVENTS } from '@zenith/shared/open-platform';
import type { CreateAppWebhookInput, UpdateAppWebhookInput } from '@zenith/shared/open-platform';
import { DRIVE_OPEN_EVENTS } from '@zenith/shared/drive';
import { config } from '../../config';
import { assertSafeOutboundUrl } from '../../lib/outbound-url';
import { notify } from '../messaging/notification-outbox.service';
import { currentUser } from '../../lib/context';
import { getCreateTenantId, exactTenantCondition, optionalExactTenantCondition } from '../../lib/tenant';
import type { JobSourceRawSummary } from '../../lib/job-monitor/registry';
import type { DbTransaction, DbExecutor } from '../../db/types';
import type { OpenPlatformEvent as DurableOpenPlatformEvent } from './open-events.service';
import { registerSystemLedgerWorker } from '../../lib/pg-boss-scheduler';

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BODY_BYTES = 4096;
const PENDING_RECOVERY_AFTER_MS = 2 * 60_000;
const RETRY_CONCURRENCY = 10;
const deliveryLimiter = createConcurrencyLimiter(RETRY_CONCURRENCY);
const WEBHOOK_OVERDUE_GRACE_MS = 10 * 60_000;

/** 同时覆盖已到期重试和派发进程崩溃后应由补投器回收的 pending。 */
export function stuckWebhookDeliveryCondition(asOf = new Date()) {
  const retryCutoff = new Date(asOf.getTime() - WEBHOOK_OVERDUE_GRACE_MS);
  const recoveryCutoff = new Date(retryCutoff.getTime() - PENDING_RECOVERY_AFTER_MS);
  return or(
    and(eq(appWebhookDeliveries.status, 'retrying'), lt(appWebhookDeliveries.nextRetryAt, retryCutoff)),
    and(eq(appWebhookDeliveries.status, 'pending'), lt(appWebhookDeliveries.createdAt, recoveryCutoff),
      or(isNull(appWebhookDeliveries.startedAt), lt(appWebhookDeliveries.startedAt, recoveryCutoff))),
  );
}

export async function getWebhookDeliveryHealth(): Promise<JobSourceRawSummary> {
  const now = new Date();
  const since = new Date(now.getTime() - 86_400_000);
  const hour = new Date(now.getTime() - 3_600_000);
  const recoveryCutoff = new Date(now.getTime() - PENDING_RECOVERY_AFTER_MS);
  const due = or(
    and(eq(appWebhookDeliveries.status, 'retrying'), lte(appWebhookDeliveries.nextRetryAt, now)),
    and(eq(appWebhookDeliveries.status, 'pending'), or(isNull(appWebhookDeliveries.startedAt), lte(appWebhookDeliveries.startedAt, recoveryCutoff))),
  );
  const [row] = await db.select({
    pending: sql<number>`count(*) filter (where ${due})::int`,
    running: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'pending' and ${gt(appWebhookDeliveries.startedAt, recoveryCutoff)})::int`,
    stuck: sql<number>`count(*) filter (where ${stuckWebhookDeliveryCondition(now)})::int`,
    dead: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed')::int`,
    failed24h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(since, appWebhookDeliveries.finishedAt)})::int`,
    succeeded24h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'success' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(since, appWebhookDeliveries.finishedAt)})::int`,
    failed1h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(hour, appWebhookDeliveries.finishedAt)})::int`,
    oldestPendingAgeSec: sql<number | null>`floor(extract(epoch from (${sql.param(now, appWebhookDeliveries.nextRetryAt)}::timestamptz - min(case when ${appWebhookDeliveries.status} = 'retrying' then ${appWebhookDeliveries.nextRetryAt} else coalesce(${appWebhookDeliveries.startedAt}, ${appWebhookDeliveries.createdAt}) end) filter (where ${due}))))::int`,
  }).from(appWebhookDeliveries).where(or(inArray(appWebhookDeliveries.status, ['pending', 'retrying', 'failed']), and(eq(appWebhookDeliveries.status, 'success'), gte(appWebhookDeliveries.finishedAt, since))));
  return {
    counts: { pending: row?.pending ?? 0, running: row?.running ?? 0, stuck: row?.stuck ?? 0, dead: row?.dead ?? 0, failed24h: row?.failed24h ?? 0, succeeded24h: row?.succeeded24h ?? 0 },
    oldestPendingAgeSec: row?.oldestPendingAgeSec ?? null, failed1h: row?.failed1h ?? 0, issues: [],
  };
}
/** 必须 HMAC 签名的事件：支付 / 退款，以及携带内部文件元数据的网盘事件 */
const SENSITIVE_WEBHOOK_EVENTS = new Set<string>([...PAYMENT_WEBHOOK_EVENTS, ...DRIVE_OPEN_EVENTS]);

export type AppWebhookDomain = 'all' | 'payment';

function currentTenantId(): number | null {
  return getCreateTenantId(currentUser());
}

function isSensitiveWebhookEvent(eventType: string): boolean {
  return SENSITIVE_WEBHOOK_EVENTS.has(eventType);
}

function assertCustomHeaders(headers: Record<string, string> | null | undefined): void {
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

function assertSubscriptionPolicy(input: {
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

function clientTenantScope(tenantId: number | null): SQL {
  return exactTenantCondition(oauth2Clients.tenantId, tenantId);
}

function subscriptionDomainScope(domain: AppWebhookDomain): SQL | undefined {
  if (domain !== 'payment') return undefined;
  return and(
    sql`cardinality(${appWebhookSubscriptions.events}) > 0`,
    arrayContained(appWebhookSubscriptions.events, [...PAYMENT_WEBHOOK_EVENTS]),
  );
}

function assertDomainEvents(events: readonly string[], domain: AppWebhookDomain): void {
  if (domain !== 'payment') return;
  if (events.length === 0 || events.some((event) => !PAYMENT_EVENT_SET.has(event))) {
    throw new HTTPException(400, { message: '支付中心 Webhook 必须显式选择支付或退款事件' });
  }
}

const PAYMENT_EVENT_SET = new Set<string>(PAYMENT_WEBHOOK_EVENTS);

function externalSubscriptionScope(tenantId: number | null, domain: AppWebhookDomain = 'all'): SQL {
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

function externalDeliveryScope(tenantId: number | null, domain: AppWebhookDomain = 'all'): SQL {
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
export function listWebhookEvents(domain: AppWebhookDomain = 'all') {
  const events = domain === 'payment' ? PAYMENT_WEBHOOK_EVENTS : OPEN_WEBHOOK_EVENTS;
  return events.map((code) => ({ code, label: OPEN_WEBHOOK_EVENT_LABELS[code] ?? code }));
}

function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('hex')}`;
}

function sign(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// ─── 映射 ─────────────────────────────────────────────────────────────────────

const SECRET_MASK = '••••••••';
const SENSITIVE_HEADER_PATTERN = /(authorization|api[_-]?key|secret|token|signature|password|passwd)/i;

/** 自定义头中疑似凭据的值不回显明文；更新时以掩码原样回传表示「保持不变」（见 updateSubscription 合并） */
function maskSensitiveHeaders(headers: Record<string, string> | null): Record<string, string> | null {
  if (!headers) return null;
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, SENSITIVE_HEADER_PATTERN.test(key) ? SECRET_MASK : value]));
}

function restoreMaskedHeaders(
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

function mapDelivery(row: AppWebhookDeliveryRow) {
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

async function ensureAppExists(clientId: string, tenantId: number | null) {
  return requireFirstRow(
    db
      .select({ id: oauth2Clients.id, tenantId: oauth2Clients.tenantId })
      .from(oauth2Clients)
      .where(and(eq(oauth2Clients.clientId, clientId), clientTenantScope(tenantId)))
      .limit(1),
    '指定的应用（AppKey）不存在', 400,
  );
}

async function getExternalSubscriptionRow(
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

async function getExternalDeliveryRow(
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

export async function listSubscriptions(opts: QueryOutputOf<typeof appWebhookContract.list>, domain: AppWebhookDomain = 'all') {
  const { page, pageSize, clientId, status, keyword } = opts;
  const tenantId = currentTenantId();
  const where = buildWhere(
    externalSubscriptionScope(tenantId, domain),
    clientId ? eq(appWebhookSubscriptions.clientId, clientId) : undefined,
    status ? eq(appWebhookSubscriptions.status, status) : undefined,
    keywordCondition(keyword, [appWebhookSubscriptions.name, appWebhookSubscriptions.url], 'ilike'),
  );
  return listRows({
    page: page,
    pageSize: pageSize,
    table: appWebhookSubscriptions,
    where,
    orderBy: listOrderBy(opts.sortBy ? appWebhookSubscriptions[opts.sortBy] : undefined, opts.sortOrder, [desc(appWebhookSubscriptions.createdAt)]),
        map: mapSubscription,
  });
}

export async function getSubscription(id: number, domain: AppWebhookDomain = 'all') {
  return mapSubscription(await getExternalSubscriptionRow(id, currentTenantId(), domain));
}

/**
 * 创建 / 更新订阅时即时校验回调地址。
 *
 * 不校验的话，内网地址在保存时一路绿灯，直到第一次投递才被 SSRF 防护拒绝——
 * 用户要翻投递日志才知道地址根本不可用。这里提前把同一套规则跑一遍，把错误
 * 反馈到表单上。开发环境可通过 OPEN_WEBHOOK_ALLOWED_HOSTS 放行本地回调地址，
 * 否则本地根本无法端到端验证投递链路。
 */
async function assertWebhookUrlReachable(rawUrl: string): Promise<void> {
  await assertSafeOutboundUrl(rawUrl, config.openPlatform.webhookAllowedHosts);
}

export async function createSubscription(input: CreateAppWebhookInput, domain: AppWebhookDomain = 'all') {
  const tenantId = currentTenantId();
  await ensureAppExists(input.clientId, tenantId);
  await assertWebhookUrlReachable(input.url.trim());
  const signMode = input.signMode ?? 'hmacSha256';
  const events = input.events ?? [];
  assertDomainEvents(events, domain);
  let secretRaw = '';
  let secretEncrypted: string | null = null;
  if (signMode === 'hmacSha256') {
    secretRaw = generateWebhookSecret();
    secretEncrypted = encryptField(secretRaw);
  }
  assertSubscriptionPolicy({
    events,
    signMode,
    hasSecret: Boolean(secretEncrypted),
    headers: input.headers,
  });
  const [row] = await db.insert(appWebhookSubscriptions).values({
    clientId: input.clientId,
    name: input.name.trim(),
    url: input.url.trim(),
    secretEncrypted,
    signMode,
    events,
    headers: input.headers ?? null,
    status: input.status ?? 'enabled',
    tenantId,
  }).returning();
  return { ...mapSubscription(row), secret: secretRaw };
}

export async function updateSubscription(id: number, input: UpdateAppWebhookInput, domain: AppWebhookDomain = 'all') {
  const existing = await getExternalSubscriptionRow(id, currentTenantId(), domain);
  if (input.url !== undefined) await assertWebhookUrlReachable(input.url.trim());
  const signMode = input.signMode ?? existing.signMode;
  const events = input.events ?? existing.events;
  assertDomainEvents(events, domain);
  // 前端编辑会把掩码后的敏感头值原样回传：掩码表示保持库内原值，真实新值则替换；删掉的键即删除
  const headers = input.headers ? restoreMaskedHeaders(input.headers, existing.headers ?? null) : existing.headers;
  const hasSecret = signMode === 'hmacSha256' && Boolean(existing.secretEncrypted);
  assertSubscriptionPolicy({ events, signMode, hasSecret, headers });
  const [row] = await db.update(appWebhookSubscriptions).set({
    name: input.name?.trim(),
    url: input.url?.trim(),
    signMode: input.signMode,
    ...(input.signMode === 'none' ? { secretEncrypted: null } : {}),
    events: input.events,
    headers,
    status: input.status,
    ...(input.status === 'enabled' ? { autoDisabledAt: null } : {}),
  }).where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(existing.tenantId ?? null, domain))).returning();
  requireRow(row, 'Webhook 订阅状态已变化，请刷新后重试', 409);
  return mapSubscription(row);
}

export async function regenerateSubscriptionSecret(id: number, domain: AppWebhookDomain = 'all') {
  const row = await getExternalSubscriptionRow(id, currentTenantId(), domain);
  const secretRaw = generateWebhookSecret();
  await db.update(appWebhookSubscriptions).set({
    secretEncrypted: encryptField(secretRaw),
    signMode: 'hmacSha256',
  }).where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(row.tenantId ?? null, domain)));
  return { id, secret: secretRaw };
}

export async function deleteSubscription(id: number, domain: AppWebhookDomain = 'all') {
  const row = await getExternalSubscriptionRow(id, currentTenantId(), domain);
  const result = await db.delete(appWebhookSubscriptions)
    .where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(row.tenantId ?? null, domain)))
    .returning();
  requireRow(result[0], 'Webhook 订阅不存在');
}

// ─── 投递日志 ─────────────────────────────────────────────────────────────────

export async function listDeliveries(opts: {
  page: number;
  pageSize: number;
  subscriptionId?: number;
  clientId?: string;
  status?: 'pending' | 'success' | 'failed' | 'retrying';
  eventType?: string;
}, domain: AppWebhookDomain = 'all') {
  const { page, pageSize, subscriptionId, clientId, status, eventType } = opts;
  const tenantId = currentTenantId();
  const where = buildWhere(
    externalDeliveryScope(tenantId, domain),
    subscriptionId ? eq(appWebhookDeliveries.subscriptionId, subscriptionId) : undefined,
    clientId ? eq(appWebhookDeliveries.clientId, clientId) : undefined,
    status ? eq(appWebhookDeliveries.status, status) : undefined,
    eventType ? eq(appWebhookDeliveries.eventType, eventType) : undefined,
  );
  return listRows({
    page: page,
    pageSize: pageSize,
    table: appWebhookDeliveries,
    where,
    orderBy: [desc(appWebhookDeliveries.createdAt)],
        map: mapDelivery,
  });
}

export async function getDelivery(id: number, domain: AppWebhookDomain = 'all') {
  return mapDelivery(await getExternalDeliveryRow(id, currentTenantId(), domain));
}

/** 手动触发测试投递 */
export async function testSubscription(id: number, domain: AppWebhookDomain = 'all') {
  const sub = await getExternalSubscriptionRow(id, currentTenantId(), domain);
  if (!sub.clientId) throw new HTTPException(409, { message: 'Webhook 订阅缺少所属应用' });
  const eventId = randomUUID();
  const delivery = requireRow(await insertDelivery({
    subscriptionId: sub.id,
    clientId: sub.clientId,
    tenantId: sub.tenantId ?? null,
    eventType: 'app.test',
    eventId,
    payload: { type: 'app.test', eventId, clientId: sub.clientId, occurredAt: formatDateTime(new Date()), data: { message: '这是一条 Webhook 测试投递' } },
  }), '测试事件已存在，请重试', 409);
  queueMicrotask(() => {
    dispatchDelivery(delivery.id, sub.tenantId ?? null).catch((err) => logger.error('[app-webhook] test dispatch failed', { deliveryId: delivery.id, err }));
  });
  return { deliveryId: delivery.id };
}

/**
 * 手动重试重置：阶梯计数归零并清除上轮响应残留、删除旧尝试记录，
 * 否则已耗尽 5 档阶梯的投递再失败一次即被判终态，「重新投递」只给一次机会与按钮语义不符。
 */
const manualRetryReset = {
  attempt: 0,
  responseStatus: null,
  responseBody: null,
  durationMs: null,
  errorMessage: null,
  finishedAt: null,
  nextRetryAt: null,
};

/** 手动重试一条投递（阶梯重置在认领事务内完成，认领失败不丢历史） */
export async function retryDelivery(id: number, domain: AppWebhookDomain = 'all') {
  const row = await getExternalDeliveryRow(id, currentTenantId(), domain);
  if (row.status !== 'failed') throw new HTTPException(400, { message: '仅最终失败的投递可手动重试' });
  const claimed = await dispatchDelivery(id, row.tenantId ?? null, { resetAttempt: true });
  requireRow(claimed, '投递已被其他任务处理，请刷新后重试', 409);
  return { deliveryId: id };
}

export async function scheduleBatchRetryDeliveries(ids: number[], domain: AppWebhookDomain = 'all') {
  const uniqueIds = [...new Set(ids)];
  requireRow(uniqueIds[0], '请选择投递记录', 400);
  if (uniqueIds.length > 100) throw new HTTPException(400, { message: '单次最多重试 100 条投递记录' });
  const tenantId = currentTenantId();
  const scheduledIds = await db.transaction(async (tx) => {
    const rows = await tx.update(appWebhookDeliveries)
      .set({
        ...manualRetryReset,
        status: 'retrying',
        nextRetryAt: new Date(),
      })
      .where(and(
        inArray(appWebhookDeliveries.id, uniqueIds),
        eq(appWebhookDeliveries.status, 'failed'),
        externalDeliveryScope(tenantId, domain),
      ))
      .returning({ id: appWebhookDeliveries.id });
    const scheduled = rows.map((row) => row.id);
    if (scheduled.length > 0) {
      await tx.delete(appWebhookAttempts).where(inArray(appWebhookAttempts.deliveryId, scheduled));
    }
    return scheduled;
  });
  return { scheduled: scheduledIds.length };
}

// ─── 内部：投递执行 ───────────────────────────────────────────────────────────

interface InsertDeliveryInput {
  subscriptionId: number;
  clientId: string | null;
  tenantId: number | null;
  eventType: string;
  eventId: string;
  payload: unknown;
}

async function insertDelivery(input: InsertDeliveryInput, executor: DbExecutor = db): Promise<AppWebhookDeliveryRow | null> {
  const [row] = await executor.insert(appWebhookDeliveries).values({
    subscriptionId: input.subscriptionId,
    clientId: input.clientId,
    tenantId: input.tenantId,
    eventType: input.eventType,
    eventId: input.eventId,
    payload: input.payload,
    status: 'pending',
  }).onConflictDoNothing({
    target: [appWebhookDeliveries.subscriptionId, appWebhookDeliveries.eventId],
  }).returning();
  return row ?? null;
}

async function updateDeliveryAfterAttempt(
  id: number,
  patch: Partial<AppWebhookDeliveryRow>,
  expectedAttempt?: number,
  tenantId?: number | null,
  expectedLeaseToken?: string | null,
): Promise<boolean> {
  const where = buildWhere(
    eq(appWebhookDeliveries.id, id),
    expectedAttempt === undefined ? undefined : eq(appWebhookDeliveries.attempt, expectedAttempt),
    optionalExactTenantCondition(appWebhookDeliveries.tenantId, tenantId),
    expectedLeaseToken ? eq(appWebhookDeliveries.leaseToken, expectedLeaseToken) : undefined,
    expectedLeaseToken ? gt(appWebhookDeliveries.leaseUntil, sql`clock_timestamp()`) : undefined,
  );
  return db.transaction(async (tx) => {
    const terminal = patch.status !== undefined;
    const rows = await tx.update(appWebhookDeliveries).set({ ...patch, ...(terminal ? { leaseToken: null, leaseUntil: null } : {}) }).where(where).returning({ id: appWebhookDeliveries.id });
    if (rows.length && expectedLeaseToken) await tx.update(appWebhookAttempts).set({
      ...(patch.requestUrl !== undefined ? { requestUrl: patch.requestUrl } : {}),
      ...(patch.responseStatus !== undefined ? { responseStatus: patch.responseStatus } : {}),
      ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      ...(terminal ? { status: patch.status === 'success' ? 'succeeded' : 'failed', finishedAt: sql`clock_timestamp()` } : {}),
    }).where(and(eq(appWebhookAttempts.deliveryId, id), eq(appWebhookAttempts.leaseToken, expectedLeaseToken), eq(appWebhookAttempts.status, 'running')));
    return rows.length > 0;
  });
}

async function readResponseTextWithTimeout(response: HttpResponse): Promise<string> {
  if (!response.raw.body) return '';
  const reader = response.raw.body.getReader();
  const decoder = new TextDecoder();
  const read = async () => {
    let text = '';
    let bytes = 0;
    while (bytes < MAX_RESPONSE_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) {
        text += decoder.decode();
        return text;
      }
      const remaining = MAX_RESPONSE_BODY_BYTES - bytes;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      text += decoder.decode(chunk, { stream: true });
      bytes += chunk.byteLength;
      if (value.byteLength > remaining || bytes >= MAX_RESPONSE_BODY_BYTES) {
        await reader.cancel();
        text += decoder.decode();
        return text;
      }
    }
    return text;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      void reader.cancel().catch((err) => logger.warn('[app-webhook] response body cancel failed', err));
      reject(new Error(`Webhook 响应体读取超时（${TIMEOUT_MS}ms）`));
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) reader.releaseLock();
  }
}

/**
 * 按尝试计数连续失败：任一投递尝试失败（含将重试的中间次）都累加，成功清零；
 * 达阈值即自动停用（不再等整条事件的重试阶梯耗尽）。测试事件不计数。
 */
async function noteSubscriptionAttemptFailure(
  sub: AppWebhookSubscriptionRow,
  delivery: AppWebhookDeliveryRow,
): Promise<{ consecutiveFailures: number; autoDisabled: boolean } | null> {
  if (delivery.eventType === 'app.test') return null;

  const [updated] = await db.update(appWebhookSubscriptions)
    .set({ consecutiveFailures: sql`${appWebhookSubscriptions.consecutiveFailures} + 1` })
    .where(and(
      eq(appWebhookSubscriptions.id, sub.id),
      exactTenantCondition(appWebhookSubscriptions.tenantId, delivery.tenantId ?? null),
    ))
    .returning({
      consecutiveFailures: appWebhookSubscriptions.consecutiveFailures,
      status: appWebhookSubscriptions.status,
    });
  if (!updated) return null;

  const threshold = config.openPlatform.webhookAutoDisableFailures;
  const autoDisabled = updated.status === 'enabled' && updated.consecutiveFailures >= threshold;
  if (autoDisabled) {
    await db.update(appWebhookSubscriptions)
      .set({ status: 'disabled', autoDisabledAt: new Date() })
      .where(and(
        eq(appWebhookSubscriptions.id, sub.id),
        exactTenantCondition(appWebhookSubscriptions.tenantId, delivery.tenantId ?? null),
      ));
  }
  return { consecutiveFailures: updated.consecutiveFailures, autoDisabled };
}

async function handleTerminalFailure(
  sub: AppWebhookSubscriptionRow,
  delivery: AppWebhookDeliveryRow,
  errorMessage: string,
  failureInfo: { consecutiveFailures: number; autoDisabled: boolean } | null,
): Promise<void> {
  if (delivery.eventType === 'app.test' || !sub.clientId) return;
  const autoDisabled = failureInfo?.autoDisabled ?? false;
  const consecutiveFailures = failureInfo?.consecutiveFailures ?? 0;
  const [owner] = await db.select({
    userId: oauth2Clients.ownerId,
    tenantId: users.tenantId,
  })
    .from(oauth2Clients)
    .leftJoin(users, eq(oauth2Clients.ownerId, users.id))
    .where(and(
      eq(oauth2Clients.clientId, sub.clientId),
      exactTenantCondition(oauth2Clients.tenantId, delivery.tenantId ?? null),
    ))
    .limit(1);
  if (!owner?.userId) return;

  const detail = autoDisabled
    ? `连续 ${consecutiveFailures} 次投递失败，已自动停用。最近错误：${errorMessage}`
    : `的事件 ${delivery.eventType} 投递最终失败。错误：${errorMessage}`;
  await notify('open-platform.webhook.delivery_failed', {
    recipients: [{ type: 'user', id: owner.userId }],
    vars: { subscriptionName: sub.name, detail },
    tenantId: sub.tenantId ?? owner.tenantId ?? null,
    link: '/open-platform/my-apps',
  }).catch((err) => logger.error('[app-webhook] failure alert failed', {
    subscriptionId: sub.id,
    deliveryId: delivery.id,
    err,
  }));
}

/** attempt 为已完成的尝试次数（1-indexed）；超出重试阶梯返回 null */
export function computeNextRetryAt(attempt: number): Date | null {
  if (attempt > OPEN_WEBHOOK_RETRY_STAGES_MINUTES.length) return null;
  return new Date(Date.now() + OPEN_WEBHOOK_RETRY_STAGES_MINUTES[attempt - 1] * 60_000);
}

/**
 * 判定投递失败是否为「永久性错误」——重试永远不会成功的那一类。
 *
 * SSRF 拦截、URL 协议非法、DNS 无法解析、证书不可信都属于配置问题而非瞬时故障：
 * 继续按阶梯重试只会白白占用投递队列，并把真正需要重试的瞬时故障挤在后面。
 * 这类失败直接置为 failed，由订阅方修正回调地址后重新触发。
 */
const PERMANENT_FAILURE_PATTERNS = [
  '出站地址不允许访问本机或内网主机',
  '出站地址解析到本机、私网或保留地址',
  '出站地址 DNS 解析失败',
  '出站地址缺少主机名',
  '出站 URL 格式无效',
  '出站 URL 仅支持 HTTP/HTTPS',
  '出站 URL 禁止携带用户名或密码',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  // 历史订阅若残留非 ASCII 头值，配置修正前重试不会成功，按永久失败处理
  'ByteString',
];

export function isPermanentDeliveryFailure(message: string): boolean {
  return PERMANENT_FAILURE_PATTERNS.some((pattern) => message.includes(pattern));
}

/** HTTP 4xx（除 408 超时与 429 限流）表示对端明确拒绝，重试无意义 */
function isPermanentResponseStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function deliveryClaimValues() {
  return { attempt: sql`${appWebhookDeliveries.attempt} + 1`, status: 'pending' as const,
    startedAt: sql`clock_timestamp()`, leaseToken: randomUUID(),
    leaseUntil: sql`clock_timestamp() + interval '2 minutes'`, nextRetryAt: null, finishedAt: null };
}
async function recordClaimedAttempts(tx: DbTransaction, rows: AppWebhookDeliveryRow[]): Promise<void> {
  if (!rows.length) return;
  await tx.update(appWebhookAttempts).set({ status: 'failed', finishedAt: sql`clock_timestamp()`, errorMessage: '投递租约过期，已由下一次尝试接管' })
    .where(and(inArray(appWebhookAttempts.deliveryId, rows.map((row) => row.id)), eq(appWebhookAttempts.status, 'running')));
  await tx.insert(appWebhookAttempts).values(rows.map((row) => ({ deliveryId: row.id, attempt: row.attempt, leaseToken: row.leaseToken! })));
}
async function claimDelivery(
  deliveryId: number,
  expectedTenantId: number | null,
  options: { resetAttempt?: boolean } = {},
): Promise<AppWebhookDeliveryRow | null> {
  return db.transaction(async (tx) => {
    // 手动重试的阶梯重置与认领同事务：先认领成功再清旧尝试，认领未命中时不触碰历史记录
    const claimValues = options.resetAttempt
      ? { ...deliveryClaimValues(), attempt: 1, responseStatus: null, responseBody: null, durationMs: null, errorMessage: null }
      : deliveryClaimValues();
    const rows = await tx.update(appWebhookDeliveries).set(claimValues).where(and(
      eq(appWebhookDeliveries.id, deliveryId), exactTenantCondition(appWebhookDeliveries.tenantId, expectedTenantId),
      or(isNull(appWebhookDeliveries.leaseUntil), lte(appWebhookDeliveries.leaseUntil, sql`clock_timestamp()`)),
      or(eq(appWebhookDeliveries.status, 'failed'), eq(appWebhookDeliveries.status, 'pending'),
        and(eq(appWebhookDeliveries.status, 'retrying'), lte(appWebhookDeliveries.nextRetryAt, sql`clock_timestamp()`))),
    )).returning();
    if (rows.length > 0 && options.resetAttempt) {
      await tx.delete(appWebhookAttempts).where(eq(appWebhookAttempts.deliveryId, deliveryId));
    }
    await recordClaimedAttempts(tx, rows); return rows[0] ?? null;
  });
}
export async function claimWebhookDeliveryBatch(limit: number): Promise<AppWebhookDeliveryRow[]> {
  if (limit <= 0) return [];
  return db.transaction(async (tx) => {
    const rows = await tx.update(appWebhookDeliveries).set(deliveryClaimValues()).where(sql`id in (
      select id from app_webhook_deliveries where
      (lease_until is null or lease_until <= clock_timestamp()) and
      (status = 'pending' or (status = 'retrying' and next_retry_at <= clock_timestamp()))
      order by coalesce(next_retry_at,created_at),id limit ${Math.min(limit, RETRY_CONCURRENCY)} for update skip locked
    )`).returning();
    await recordClaimedAttempts(tx, rows); return rows;
  });
}

export async function dispatchDelivery(
  deliveryId: number,
  expectedTenantId: number | null,
  options: { resetAttempt?: boolean } = {},
): Promise<boolean> {
  return deliveryLimiter.run(async () => {
    const delivery = await claimDelivery(deliveryId, expectedTenantId, options);
    return delivery ? dispatchClaimedDelivery(delivery) : false;
  });
}
async function dispatchClaimedDelivery(delivery: AppWebhookDeliveryRow): Promise<boolean> {
  const deliveryId = delivery.id;
  const tenantId = delivery.tenantId ?? null;
  const [sub] = await db
    .select()
    .from(appWebhookSubscriptions)
    .where(and(
      eq(appWebhookSubscriptions.id, delivery.subscriptionId),
      exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId),
    ))
    .limit(1);
  if (!sub || sub.status !== 'enabled') {
    await updateDeliveryAfterAttempt(
      deliveryId,
      { status: 'failed', errorMessage: '订阅已被删除或禁用', finishedAt: new Date() },
      delivery.attempt,
      tenantId,
    delivery.leaseToken);
    return true;
  }

  if (!sub.internal) {
    if (!sub.clientId || sub.clientId !== delivery.clientId) {
      await updateDeliveryAfterAttempt(deliveryId, {
        status: 'failed', errorMessage: '订阅与投递的应用身份不一致', finishedAt: new Date(),
      }, delivery.attempt, tenantId, delivery.leaseToken);
      return true;
    }
    const [client] = await db
      .select({ id: oauth2Clients.id })
      .from(oauth2Clients)
      .where(and(eq(oauth2Clients.clientId, sub.clientId), clientTenantScope(tenantId)))
      .limit(1);
    if (!client) {
      await updateDeliveryAfterAttempt(deliveryId, {
        status: 'failed', errorMessage: '订阅所属应用不存在或租户不一致', finishedAt: new Date(),
      }, delivery.attempt, tenantId, delivery.leaseToken);
      return true;
    }
  }

  let decryptedSecret: string | null;
  try {
    decryptedSecret = sub.secretEncrypted ? decryptField(sub.secretEncrypted) : null;
    assertSubscriptionPolicy({
      events: sub.events ?? [],
      signMode: sub.signMode,
      hasSecret: Boolean(decryptedSecret),
      headers: sub.headers,
    });
    if (isSensitiveWebhookEvent(delivery.eventType) && !(sub.events ?? []).includes(delivery.eventType)) {
      throw new HTTPException(400, { message: '支付与退款事件必须显式订阅' });
    }
  } catch (err) {
    await updateDeliveryAfterAttempt(deliveryId, {
      status: 'failed',
      errorMessage: (err instanceof Error ? err.message : 'Webhook 安全策略校验失败').slice(0, 1024),
      finishedAt: new Date(),
    }, delivery.attempt, tenantId, delivery.leaseToken);
    return true;
  }

  const attempt = delivery.attempt;
  if (delivery.eventType !== 'app.test') {
    const event = { ...(delivery.payload as DurableOpenPlatformEvent), tenantId: delivery.tenantId ?? null };
    const authorized = (await findMatchingSubscriptions(event)).some((candidate) => candidate.id === sub.id);
    if (!authorized) {
      await updateDeliveryAfterAttempt(deliveryId, { status: 'failed', errorMessage: '事件订阅或对象授权已撤销', finishedAt: new Date() }, attempt, tenantId, delivery.leaseToken);
      return true;
    }
  }
  const bodyStr = JSON.stringify(delivery.payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = {
    ...(sub.headers ?? {}),
    'Content-Type': 'application/json',
    'X-Zenith-Event': delivery.eventType,
    'X-Zenith-Event-Id': delivery.eventId,
    'X-Zenith-Delivery-Id': String(delivery.id),
    'X-Zenith-Attempt': String(attempt),
  };
  if (sub.signMode === 'hmacSha256') {
    if (decryptedSecret) headers[OPEN_WEBHOOK_SIGNATURE_HEADER] = `t=${timestamp},v1=${sign(decryptedSecret, timestamp, bodyStr)}`;
  }

  if (!await updateDeliveryAfterAttempt(deliveryId, { requestUrl: sub.url }, attempt, tenantId, delivery.leaseToken)) return false;

  const t0 = Date.now();
  try {
    const resp = await httpPost(sub.url, bodyStr, {
      headers,
      timeout: TIMEOUT_MS,
      ssrfProtection: true,
      ssrfAllowlist: config.openPlatform.webhookAllowedHosts,
      httpLog: { level: 'off' },
    });
    const durationMs = Date.now() - t0;
    const respText = await readResponseTextWithTimeout(resp);
    if (resp.ok) {
      const updated = await updateDeliveryAfterAttempt(deliveryId, {
        status: 'success',
        responseStatus: resp.status,
        responseBody: respText.slice(0, 4096),
        durationMs,
        finishedAt: new Date(),
        errorMessage: null,
        nextRetryAt: null,
      }, attempt, tenantId, delivery.leaseToken);
      if (!updated) return false;
      await db.update(appWebhookSubscriptions)
        .set({ consecutiveFailures: 0, lastDeliveryAt: new Date() })
        .where(and(eq(appWebhookSubscriptions.id, sub.id), exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId)));
      return true;
    }
    const permanent = isPermanentResponseStatus(resp.status);
    const nextRetryAt = permanent ? null : computeNextRetryAt(attempt);
    const updated = await updateDeliveryAfterAttempt(deliveryId, {
      status: nextRetryAt ? 'retrying' : 'failed',
      responseStatus: resp.status,
      responseBody: respText.slice(0, 4096),
      durationMs,
      errorMessage: permanent ? `HTTP ${resp.status}（对端拒绝，不再重试）` : `HTTP ${resp.status}`,
      nextRetryAt,
      finishedAt: nextRetryAt ? null : new Date(),
    }, attempt, tenantId, delivery.leaseToken);
    if (!updated) return false;
    await db.update(appWebhookSubscriptions).set({ lastDeliveryAt: new Date() }).where(and(
      eq(appWebhookSubscriptions.id, sub.id),
      exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId),
    ));
    const failureInfo = await noteSubscriptionAttemptFailure(sub, delivery);
    if (!nextRetryAt) await handleTerminalFailure(sub, delivery, `HTTP ${resp.status}`, failureInfo);
  } catch (err) {
    const durationMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    const permanent = isPermanentDeliveryFailure(msg);
    const nextRetryAt = permanent ? null : computeNextRetryAt(attempt);
    const errorMessage = permanent ? `${msg}（配置错误，不再重试）` : msg;
    const updated = await updateDeliveryAfterAttempt(deliveryId, {
      status: nextRetryAt ? 'retrying' : 'failed',
      errorMessage: errorMessage.slice(0, 1024),
      durationMs,
      nextRetryAt,
      finishedAt: nextRetryAt ? null : new Date(),
    }, attempt, tenantId, delivery.leaseToken);
    if (!updated) return false;
    const failureInfo = await noteSubscriptionAttemptFailure(sub, delivery);
    if (!nextRetryAt) await handleTerminalFailure(sub, delivery, errorMessage.slice(0, 1024), failureInfo);
  }
  return true;
}

/**
 * 事件 → 订阅匹配。
 *
 * 应用域事件（带 clientId）定向投递给该应用；站点域事件（cms.*，无 clientId）
 * 广播给「已被授权该站点」的应用 —— 授权表是唯一的可见性来源，未授权应用即便
 * 订阅了事件类型也收不到，避免通过 Webhook 侧信道泄露其他站点的内容变更。
 * 平台域事件（iot.* 等，无 clientId 无站点范围）仅投递给**显式**订阅了该事件
 * 类型、且未绑定 CMS 站点的订阅 —— 不含空列表通配，避免站点通配订阅被平台事件打扰。
 */
async function findMatchingSubscriptions(event: DurableOpenPlatformEvent, executor: DbExecutor = db): Promise<AppWebhookSubscriptionRow[]> {
  const siteId = event.scope?.siteId;
  if (event.clientId) {
    const [client] = await executor
      .select({ tenantId: oauth2Clients.tenantId })
      .from(oauth2Clients)
      .where(eq(oauth2Clients.clientId, event.clientId))
      .limit(1);
    if (!client) return [];
    if (event.tenantId !== undefined && (client.tenantId ?? null) !== event.tenantId) return [];
    const rows = await executor.select().from(appWebhookSubscriptions)
      .where(and(
        eq(appWebhookSubscriptions.clientId, event.clientId),
        exactTenantCondition(appWebhookSubscriptions.tenantId, client.tenantId ?? null),
        eq(appWebhookSubscriptions.internal, false),
        eq(appWebhookSubscriptions.status, 'enabled'),
      ));
    return rows.filter((s) => matchesEventType(s, event.type) && matchesSite(s, siteId));
  }
  if (siteId == null) {
    // DB 预过滤（租户+站点+事件显式订阅）收敛扫描面，内存过滤仍为最终判定
    const rows = await executor.select().from(appWebhookSubscriptions)
      .where(and(
        eq(appWebhookSubscriptions.status, 'enabled'),
        exactTenantCondition(appWebhookSubscriptions.tenantId, event.tenantId ?? null),
        isNull(appWebhookSubscriptions.cmsSiteId),
        arrayContained(appWebhookSubscriptions.events, [event.type]),
      ));
    const validRows = await filterClientTenantScopes(rows, executor);
    // 无 clientId 的平台事件必须携带租户；缺失租户时只允许平台级订阅，
    // 绝不把设备/告警/支付数据广播给任意租户。
    const platformMatches = validRows.filter((s) => (s.tenantId ?? null) === (event.tenantId ?? null)
      && matchesEventType(s, event.type)
      && (s.events ?? []).includes(event.type)
      && s.cmsSiteId == null);
    // 网盘空间域事件：外部应用还必须被治理侧显式授权该空间，未授权空间的文件变更对应用不可见
    const spaceId = event.scope?.spaceId;
    if (spaceId == null || platformMatches.length === 0) return platformMatches;
    const { clientIdsGrantedForSpace } = await import('../drive/drive-open.service');
    const granted = await clientIdsGrantedForSpace(spaceId, platformMatches.map((s) => s.clientId).filter((id): id is string => id != null), executor);
    return platformMatches.filter((s) => s.clientId != null && granted.has(s.clientId));
  }

  // DB 预过滤：未绑站点或本站点、且事件显式订阅或空列表通配（敏感事件的显式性由内存 matchesEventType 复核）
  const rows = await executor.select().from(appWebhookSubscriptions)
    .where(and(
      eq(appWebhookSubscriptions.status, 'enabled'),
      or(isNull(appWebhookSubscriptions.cmsSiteId), eq(appWebhookSubscriptions.cmsSiteId, siteId)),
      or(eq(sql`cardinality(${appWebhookSubscriptions.events})`, 0), arrayContained(appWebhookSubscriptions.events, [event.type])),
    ));
  const validRows = await filterClientTenantScopes(rows, executor);
  const candidates = validRows.filter((s) => matchesEventType(s, event.type) && matchesSite(s, siteId));
  if (candidates.length === 0) return [];

  // 内部订阅由站点 Webhook 配置托管，不需要开放应用授权；外部应用必须显式授权该站点
  const externalClientIds = [...new Set(candidates
    .filter((s): s is AppWebhookSubscriptionRow & { clientId: string } => !s.internal && s.clientId != null)
    .map((s) => s.clientId))];
  const granted = externalClientIds.length > 0
    ? new Set((await executor.select({ clientId: cmsOpenAppGrants.clientId }).from(cmsOpenAppGrants).where(and(
        eq(cmsOpenAppGrants.siteId, siteId),
        eq(cmsOpenAppGrants.status, 'enabled'),
        inArray(cmsOpenAppGrants.clientId, externalClientIds),
      ))).map((row) => row.clientId))
    : new Set<string>();
  return candidates.filter((s) => s.internal || (s.clientId != null && granted.has(s.clientId)));
}

function matchesEventType(sub: AppWebhookSubscriptionRow, type: string): boolean {
  const events = sub.events ?? [];
  if (isSensitiveWebhookEvent(type)) {
    return events.includes(type) && sub.signMode === 'hmacSha256' && Boolean(sub.secretEncrypted);
  }
  return events.length === 0 || events.includes(type);
}

async function filterClientTenantScopes(rows: AppWebhookSubscriptionRow[], executor: DbExecutor = db): Promise<AppWebhookSubscriptionRow[]> {
  const clientIds = [...new Set(rows
    .filter((row): row is AppWebhookSubscriptionRow & { clientId: string } => !row.internal && row.clientId != null)
    .map((row) => row.clientId))];
  const clients = clientIds.length > 0
    ? await executor
      .select({ clientId: oauth2Clients.clientId, tenantId: oauth2Clients.tenantId })
      .from(oauth2Clients)
      .where(inArray(oauth2Clients.clientId, clientIds))
    : [];
  const tenantByClientId = new Map(clients.map((client) => [client.clientId, client.tenantId ?? null]));
  return rows.filter((row) => {
    if (row.internal) return row.clientId == null;
    return row.clientId != null
      && tenantByClientId.has(row.clientId)
      && tenantByClientId.get(row.clientId) === (row.tenantId ?? null);
  });
}

function matchesSite(sub: AppWebhookSubscriptionRow, siteId: number | undefined): boolean {
  if (sub.cmsSiteId == null) return true;
  return sub.cmsSiteId === siteId;
}

/** Persist downstream intents in the same transaction as the consumer receipt. */
export async function prepareAppWebhookDeliveriesWithin(tx: DbTransaction, event: DurableOpenPlatformEvent): Promise<number[]> {
  const subscriptions = await findMatchingSubscriptions(event, tx);
  const { type, eventId, clientId, occurredAt, scope, data } = event;
  const publicEvent = { type, eventId, clientId, occurredAt, scope, data };
  if (!subscriptions.length) return [];
  const ids: number[] = [];
  for (let offset = 0; offset < subscriptions.length; offset += 250) {
    const rows = await tx.insert(appWebhookDeliveries).values(subscriptions.slice(offset, offset + 250).map((sub) => ({
      subscriptionId: sub.id, clientId: sub.clientId, tenantId: sub.tenantId ?? null,
      eventType: event.type, eventId: event.eventId, payload: publicEvent, status: 'pending' as const,
    }))).onConflictDoNothing({ target: [appWebhookDeliveries.subscriptionId, appWebhookDeliveries.eventId] }).returning({ id: appWebhookDeliveries.id });
    ids.push(...rows.map((row) => row.id));
  }
  return ids;
}

/** 由定时任务调用：扫描到期重试的投递并触发派发 */
export async function retryAppWebhookDeliveries(): Promise<{ retried: number }> {
  const deadline = Date.now() + 40_000;
  let retried = 0;
  while (Date.now() < deadline) {
    const available = RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending;
    if (available <= 0) break;
    const rows = await claimWebhookDeliveryBatch(available);
    if (!rows.length) break;
    const results = await mapWithConcurrency(rows, available, (row) => deliveryLimiter.run(async () => {
      try { return await dispatchClaimedDelivery(row); }
      catch (err) { logger.error('[app-webhook] batch dispatch failed; lease recovery will retry', { deliveryId: row.id, err }); return false; }
    }));
    retried += results.filter(Boolean).length;
  }
  return { retried };
}

export async function registerAppWebhookWorker(): Promise<void> {
  await registerSystemLedgerWorker<AppWebhookDeliveryRow>({
    name: 'app-webhook-deliveries', title: '应用 Webhook 投递', module: '开放平台',
    description: '领取持久化投递意图，执行授权复检、限流外呼和独立重试', concurrency: RETRY_CONCURRENCY,
    pollingIntervalMs: 2000,
    claim: (available) => claimWebhookDeliveryBatch(Math.min(available, Math.max(0, RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending))),
    execute: (row) => deliveryLimiter.run(() => dispatchClaimedDelivery(row)),
    onError: (error) => logger.error('[app-webhook] worker failed', { error }),
  });
}
