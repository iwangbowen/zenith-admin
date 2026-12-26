/** Webhook 投递、重试与派发执行（原 app-webhooks.service.ts）。 */
import logger from '../../../lib/logger';
import { config } from '../../../config';
import { db } from '../../../db';
import {
  appWebhookSubscriptions,
  appWebhookDeliveries,
  appWebhookAttempts,
  oauth2Clients,
  users,
} from '../../../db/schema';
import type { AppWebhookSubscriptionRow, AppWebhookDeliveryRow } from '../../../db/schema';
import type { DbTransaction, DbExecutor } from '../../../db/types';
import { createConcurrencyLimiter } from '../../../lib/concurrency';
import { formatDateTime } from '../../../lib/datetime';
import { requireRow } from '../../../lib/db-assert';
import { decryptField } from '../../../lib/encryption';
import { httpPost, type HttpResponse } from '../../../lib/http-client';
import { currentPersistedOtelContext } from '../../../lib/telemetry-context';
import type { JobSourceRawSummary } from '../../../lib/job-monitor/registry';
import { listRows } from '../../../lib/list-query';
import { exactTenantCondition, optionalExactTenantCondition } from '../../../lib/tenant';
import { buildWhere } from '../../../lib/where-helpers';
import { notify } from '../../messaging/notification-outbox.service';
import type { OpenPlatformEvent as DurableOpenPlatformEvent } from '../open-events.service';
import { findMatchingSubscriptions } from './matching';
import {
  TIMEOUT_MS,
  MAX_RESPONSE_BODY_BYTES,
  PENDING_RECOVERY_AFTER_MS,
  RETRY_CONCURRENCY,
  WEBHOOK_OVERDUE_GRACE_MS,
  currentTenantId,
  isSensitiveWebhookEvent,
  assertSubscriptionPolicy,
  clientTenantScope,
  externalDeliveryScope,
  sign,
  mapDelivery,
  loadExternalSubscriptionRow,
  loadExternalDeliveryRow,
} from './shared';
import type { AppWebhookDomain } from './shared';
import { OPEN_WEBHOOK_SIGNATURE_HEADER, OPEN_WEBHOOK_RETRY_STAGES_MINUTES } from '@zenith/shared/open-platform';
import { eq, and, or, desc, gt, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';

export const deliveryLimiter = createConcurrencyLimiter(RETRY_CONCURRENCY);

/** 同时覆盖已到期重试和派发进程崩溃后应由补投器回收的 pending。 */
export function stuckWebhookDeliveryCondition(asOf = new Date()) {
  const retryCutoff = new Date(asOf.getTime() - WEBHOOK_OVERDUE_GRACE_MS);
  const recoveryCutoff = new Date(retryCutoff.getTime() - PENDING_RECOVERY_AFTER_MS);
  return or(
    and(eq(appWebhookDeliveries.status, 'retrying'), lt(appWebhookDeliveries.nextRetryAt, retryCutoff)),
    and(
      eq(appWebhookDeliveries.status, 'pending'),
      lt(appWebhookDeliveries.createdAt, recoveryCutoff),
      or(isNull(appWebhookDeliveries.startedAt), lt(appWebhookDeliveries.startedAt, recoveryCutoff)),
    ),
  );
}

export async function getWebhookDeliveryHealth(): Promise<JobSourceRawSummary> {
  const now = new Date();
  const since = new Date(now.getTime() - 86_400_000);
  const hour = new Date(now.getTime() - 3_600_000);
  const recoveryCutoff = new Date(now.getTime() - PENDING_RECOVERY_AFTER_MS);
  const due = or(
    and(eq(appWebhookDeliveries.status, 'retrying'), lte(appWebhookDeliveries.nextRetryAt, now)),
    and(
      eq(appWebhookDeliveries.status, 'pending'),
      or(isNull(appWebhookDeliveries.startedAt), lte(appWebhookDeliveries.startedAt, recoveryCutoff)),
    ),
  );
  const [row] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${due})::int`,
      running: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'pending' and ${gt(appWebhookDeliveries.startedAt, recoveryCutoff)})::int`,
      stuck: sql<number>`count(*) filter (where ${stuckWebhookDeliveryCondition(now)})::int`,
      dead: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed')::int`,
      failed24h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(since, appWebhookDeliveries.finishedAt)})::int`,
      succeeded24h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'success' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(since, appWebhookDeliveries.finishedAt)})::int`,
      failed1h: sql<number>`count(*) filter (where ${appWebhookDeliveries.status} = 'failed' and ${appWebhookDeliveries.finishedAt} >= ${sql.param(hour, appWebhookDeliveries.finishedAt)})::int`,
      oldestPendingAgeSec: sql<
        number | null
      >`floor(extract(epoch from (${sql.param(now, appWebhookDeliveries.nextRetryAt)}::timestamptz - min(case when ${appWebhookDeliveries.status} = 'retrying' then ${appWebhookDeliveries.nextRetryAt} else coalesce(${appWebhookDeliveries.startedAt}, ${appWebhookDeliveries.createdAt}) end) filter (where ${due}))))::int`,
    })
    .from(appWebhookDeliveries)
    .where(
      or(
        inArray(appWebhookDeliveries.status, ['pending', 'retrying', 'failed']),
        and(eq(appWebhookDeliveries.status, 'success'), gte(appWebhookDeliveries.finishedAt, since)),
      ),
    );
  return {
    counts: {
      pending: row?.pending ?? 0,
      running: row?.running ?? 0,
      stuck: row?.stuck ?? 0,
      dead: row?.dead ?? 0,
      failed24h: row?.failed24h ?? 0,
      succeeded24h: row?.succeeded24h ?? 0,
    },
    oldestPendingAgeSec: row?.oldestPendingAgeSec ?? null,
    failed1h: row?.failed1h ?? 0,
    issues: [],
  };
}

// ─── 投递日志 ─────────────────────────────────────────────────────────────────

export async function listDeliveries(
  opts: {
    page: number;
    pageSize: number;
    subscriptionId?: number;
    clientId?: string;
    status?: 'pending' | 'success' | 'failed' | 'retrying';
    eventType?: string;
  },
  domain: AppWebhookDomain = 'all',
) {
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
  return mapDelivery(await loadExternalDeliveryRow(id, currentTenantId(), domain));
}

/** 手动触发测试投递 */
export async function testSubscription(id: number, domain: AppWebhookDomain = 'all') {
  const sub = await loadExternalSubscriptionRow(id, currentTenantId(), domain);
  if (!sub.clientId) throw new HTTPException(409, { message: 'Webhook 订阅缺少所属应用' });
  const eventId = randomUUID();
  const delivery = requireRow(
    await insertDelivery({
      subscriptionId: sub.id,
      clientId: sub.clientId,
      tenantId: sub.tenantId ?? null,
      eventType: 'app.test',
      eventId,
      payload: {
        type: 'app.test',
        eventId,
        clientId: sub.clientId,
        occurredAt: formatDateTime(new Date()),
        data: { message: '这是一条 Webhook 测试投递' },
      },
    }),
    '测试事件已存在，请重试',
    409,
  );
  queueMicrotask(() => {
    dispatchDelivery(delivery.id, sub.tenantId ?? null).catch((err) =>
      logger.error('[app-webhook] test dispatch failed', { deliveryId: delivery.id, err }),
    );
  });
  return { deliveryId: delivery.id };
}

/**
 * 手动重试重置：阶梯计数归零并清除上轮响应残留、删除旧尝试记录，
 * 否则已耗尽 5 档阶梯的投递再失败一次即被判终态，「重新投递」只给一次机会与按钮语义不符。
 */
export const manualRetryReset = {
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
  const row = await loadExternalDeliveryRow(id, currentTenantId(), domain);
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
    const rows = await tx
      .update(appWebhookDeliveries)
      .set({
        ...manualRetryReset,
        status: 'retrying',
        nextRetryAt: new Date(),
      })
      .where(
        and(
          inArray(appWebhookDeliveries.id, uniqueIds),
          eq(appWebhookDeliveries.status, 'failed'),
          externalDeliveryScope(tenantId, domain),
        ),
      )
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

export interface InsertDeliveryInput {
  subscriptionId: number;
  clientId: string | null;
  tenantId: number | null;
  eventType: string;
  eventId: string;
  payload: unknown;
}

export async function insertDelivery(
  input: InsertDeliveryInput,
  executor: DbExecutor = db,
): Promise<AppWebhookDeliveryRow | null> {
  const [row] = await executor
    .insert(appWebhookDeliveries)
    .values({
      subscriptionId: input.subscriptionId,
      clientId: input.clientId,
      tenantId: input.tenantId,
      eventType: input.eventType,
      eventId: input.eventId,
      payload: input.payload,
      status: 'pending',
      ...currentPersistedOtelContext(),
    })
    .onConflictDoNothing({
      target: [appWebhookDeliveries.subscriptionId, appWebhookDeliveries.eventId],
    })
    .returning();
  return row ?? null;
}

export async function updateDeliveryAfterAttempt(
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
    const rows = await tx
      .update(appWebhookDeliveries)
      .set({ ...patch, ...(terminal ? { leaseToken: null, leaseUntil: null } : {}) })
      .where(where)
      .returning({ id: appWebhookDeliveries.id });
    if (rows.length && expectedLeaseToken)
      await tx
        .update(appWebhookAttempts)
        .set({
          ...(patch.requestUrl !== undefined ? { requestUrl: patch.requestUrl } : {}),
          ...(patch.responseStatus !== undefined ? { responseStatus: patch.responseStatus } : {}),
          ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
          ...(terminal
            ? { status: patch.status === 'success' ? 'succeeded' : 'failed', finishedAt: sql`clock_timestamp()` }
            : {}),
        })
        .where(
          and(
            eq(appWebhookAttempts.deliveryId, id),
            eq(appWebhookAttempts.leaseToken, expectedLeaseToken),
            eq(appWebhookAttempts.status, 'running'),
          ),
        );
    return rows.length > 0;
  });
}

export async function readResponseTextWithTimeout(response: HttpResponse): Promise<string> {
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
export async function noteSubscriptionAttemptFailure(
  sub: AppWebhookSubscriptionRow,
  delivery: AppWebhookDeliveryRow,
): Promise<{ consecutiveFailures: number; autoDisabled: boolean } | null> {
  if (delivery.eventType === 'app.test') return null;

  const [updated] = await db
    .update(appWebhookSubscriptions)
    .set({ consecutiveFailures: sql`${appWebhookSubscriptions.consecutiveFailures} + 1` })
    .where(
      and(
        eq(appWebhookSubscriptions.id, sub.id),
        exactTenantCondition(appWebhookSubscriptions.tenantId, delivery.tenantId ?? null),
      ),
    )
    .returning({
      consecutiveFailures: appWebhookSubscriptions.consecutiveFailures,
      status: appWebhookSubscriptions.status,
    });
  if (!updated) return null;

  const threshold = config.openPlatform.webhookAutoDisableFailures;
  const autoDisabled = updated.status === 'enabled' && updated.consecutiveFailures >= threshold;
  if (autoDisabled) {
    await db
      .update(appWebhookSubscriptions)
      .set({ status: 'disabled', autoDisabledAt: new Date() })
      .where(
        and(
          eq(appWebhookSubscriptions.id, sub.id),
          exactTenantCondition(appWebhookSubscriptions.tenantId, delivery.tenantId ?? null),
        ),
      );
  }
  return { consecutiveFailures: updated.consecutiveFailures, autoDisabled };
}

export async function handleTerminalFailure(
  sub: AppWebhookSubscriptionRow,
  delivery: AppWebhookDeliveryRow,
  errorMessage: string,
  failureInfo: { consecutiveFailures: number; autoDisabled: boolean } | null,
): Promise<void> {
  if (delivery.eventType === 'app.test' || !sub.clientId) return;
  const autoDisabled = failureInfo?.autoDisabled ?? false;
  const consecutiveFailures = failureInfo?.consecutiveFailures ?? 0;
  const [owner] = await db
    .select({
      userId: oauth2Clients.ownerId,
      tenantId: users.tenantId,
    })
    .from(oauth2Clients)
    .leftJoin(users, eq(oauth2Clients.ownerId, users.id))
    .where(
      and(
        eq(oauth2Clients.clientId, sub.clientId),
        exactTenantCondition(oauth2Clients.tenantId, delivery.tenantId ?? null),
      ),
    )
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
  }).catch((err) =>
    logger.error('[app-webhook] failure alert failed', {
      subscriptionId: sub.id,
      deliveryId: delivery.id,
      err,
    }),
  );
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
export const PERMANENT_FAILURE_PATTERNS = [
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
export function isPermanentResponseStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export function deliveryClaimValues() {
  return {
    attempt: sql`${appWebhookDeliveries.attempt} + 1`,
    status: 'pending' as const,
    startedAt: sql`clock_timestamp()`,
    leaseToken: randomUUID(),
    leaseUntil: sql`clock_timestamp() + interval '2 minutes'`,
    nextRetryAt: null,
    finishedAt: null,
  };
}
export async function recordClaimedAttempts(tx: DbTransaction, rows: AppWebhookDeliveryRow[]): Promise<void> {
  if (!rows.length) return;
  await tx
    .update(appWebhookAttempts)
    .set({ status: 'failed', finishedAt: sql`clock_timestamp()`, errorMessage: '投递租约过期，已由下一次尝试接管' })
    .where(
      and(
        inArray(
          appWebhookAttempts.deliveryId,
          rows.map((row) => row.id),
        ),
        eq(appWebhookAttempts.status, 'running'),
      ),
    );
  await tx
    .insert(appWebhookAttempts)
    .values(rows.map((row) => ({ deliveryId: row.id, attempt: row.attempt, leaseToken: row.leaseToken! })));
}
export async function claimDelivery(
  deliveryId: number,
  expectedTenantId: number | null,
  options: { resetAttempt?: boolean } = {},
): Promise<AppWebhookDeliveryRow | null> {
  return db.transaction(async (tx) => {
    // 手动重试的阶梯重置与认领同事务：先认领成功再清旧尝试，认领未命中时不触碰历史记录
    const claimValues = options.resetAttempt
      ? {
          ...deliveryClaimValues(),
          attempt: 1,
          responseStatus: null,
          responseBody: null,
          durationMs: null,
          errorMessage: null,
        }
      : deliveryClaimValues();
    const rows = await tx
      .update(appWebhookDeliveries)
      .set(claimValues)
      .where(
        and(
          eq(appWebhookDeliveries.id, deliveryId),
          exactTenantCondition(appWebhookDeliveries.tenantId, expectedTenantId),
          or(isNull(appWebhookDeliveries.leaseUntil), lte(appWebhookDeliveries.leaseUntil, sql`clock_timestamp()`)),
          or(
            eq(appWebhookDeliveries.status, 'failed'),
            eq(appWebhookDeliveries.status, 'pending'),
            and(
              eq(appWebhookDeliveries.status, 'retrying'),
              lte(appWebhookDeliveries.nextRetryAt, sql`clock_timestamp()`),
            ),
          ),
        ),
      )
      .returning();
    if (rows.length > 0 && options.resetAttempt) {
      await tx.delete(appWebhookAttempts).where(eq(appWebhookAttempts.deliveryId, deliveryId));
    }
    await recordClaimedAttempts(tx, rows);
    return rows[0] ?? null;
  });
}
export async function claimWebhookDeliveryBatch(limit: number): Promise<AppWebhookDeliveryRow[]> {
  if (limit <= 0) return [];
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(appWebhookDeliveries)
      .set(deliveryClaimValues())
      .where(sql`id in (
      select id from app_webhook_deliveries where
      (lease_until is null or lease_until <= clock_timestamp()) and
      (status = 'pending' or (status = 'retrying' and next_retry_at <= clock_timestamp()))
      order by coalesce(next_retry_at,created_at),id limit ${Math.min(limit, RETRY_CONCURRENCY)} for update skip locked
    )`)
      .returning();
    await recordClaimedAttempts(tx, rows);
    return rows;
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
export async function dispatchClaimedDelivery(delivery: AppWebhookDeliveryRow): Promise<boolean> {
  const deliveryId = delivery.id;
  const tenantId = delivery.tenantId ?? null;
  const [sub] = await db
    .select()
    .from(appWebhookSubscriptions)
    .where(
      and(
        eq(appWebhookSubscriptions.id, delivery.subscriptionId),
        exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!sub || sub.status !== 'enabled') {
    await updateDeliveryAfterAttempt(
      deliveryId,
      { status: 'failed', errorMessage: '订阅已被删除或禁用', finishedAt: new Date() },
      delivery.attempt,
      tenantId,
      delivery.leaseToken,
    );
    return true;
  }

  if (!sub.internal) {
    if (!sub.clientId || sub.clientId !== delivery.clientId) {
      await updateDeliveryAfterAttempt(
        deliveryId,
        {
          status: 'failed',
          errorMessage: '订阅与投递的应用身份不一致',
          finishedAt: new Date(),
        },
        delivery.attempt,
        tenantId,
        delivery.leaseToken,
      );
      return true;
    }
    const [client] = await db
      .select({ id: oauth2Clients.id })
      .from(oauth2Clients)
      .where(and(eq(oauth2Clients.clientId, sub.clientId), clientTenantScope(tenantId)))
      .limit(1);
    if (!client) {
      await updateDeliveryAfterAttempt(
        deliveryId,
        {
          status: 'failed',
          errorMessage: '订阅所属应用不存在或租户不一致',
          finishedAt: new Date(),
        },
        delivery.attempt,
        tenantId,
        delivery.leaseToken,
      );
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
    await updateDeliveryAfterAttempt(
      deliveryId,
      {
        status: 'failed',
        errorMessage: (err instanceof Error ? err.message : 'Webhook 安全策略校验失败').slice(0, 1024),
        finishedAt: new Date(),
      },
      delivery.attempt,
      tenantId,
      delivery.leaseToken,
    );
    return true;
  }

  const attempt = delivery.attempt;
  if (delivery.eventType !== 'app.test') {
    const event = { ...(delivery.payload as DurableOpenPlatformEvent), tenantId: delivery.tenantId ?? null };
    const authorized = (await findMatchingSubscriptions(event)).some((candidate) => candidate.id === sub.id);
    if (!authorized) {
      await updateDeliveryAfterAttempt(
        deliveryId,
        { status: 'failed', errorMessage: '事件订阅或对象授权已撤销', finishedAt: new Date() },
        attempt,
        tenantId,
        delivery.leaseToken,
      );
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
    if (decryptedSecret)
      headers[OPEN_WEBHOOK_SIGNATURE_HEADER] = `t=${timestamp},v1=${sign(decryptedSecret, timestamp, bodyStr)}`;
  }

  if (!(await updateDeliveryAfterAttempt(deliveryId, { requestUrl: sub.url }, attempt, tenantId, delivery.leaseToken)))
    return false;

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
      const updated = await updateDeliveryAfterAttempt(
        deliveryId,
        {
          status: 'success',
          responseStatus: resp.status,
          responseBody: respText.slice(0, 4096),
          durationMs,
          finishedAt: new Date(),
          errorMessage: null,
          nextRetryAt: null,
        },
        attempt,
        tenantId,
        delivery.leaseToken,
      );
      if (!updated) return false;
      await db
        .update(appWebhookSubscriptions)
        .set({ consecutiveFailures: 0, lastDeliveryAt: new Date() })
        .where(
          and(eq(appWebhookSubscriptions.id, sub.id), exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId)),
        );
      return true;
    }
    const permanent = isPermanentResponseStatus(resp.status);
    const nextRetryAt = permanent ? null : computeNextRetryAt(attempt);
    const updated = await updateDeliveryAfterAttempt(
      deliveryId,
      {
        status: nextRetryAt ? 'retrying' : 'failed',
        responseStatus: resp.status,
        responseBody: respText.slice(0, 4096),
        durationMs,
        errorMessage: permanent ? `HTTP ${resp.status}（对端拒绝，不再重试）` : `HTTP ${resp.status}`,
        nextRetryAt,
        finishedAt: nextRetryAt ? null : new Date(),
      },
      attempt,
      tenantId,
      delivery.leaseToken,
    );
    if (!updated) return false;
    await db
      .update(appWebhookSubscriptions)
      .set({ lastDeliveryAt: new Date() })
      .where(
        and(eq(appWebhookSubscriptions.id, sub.id), exactTenantCondition(appWebhookSubscriptions.tenantId, tenantId)),
      );
    const failureInfo = await noteSubscriptionAttemptFailure(sub, delivery);
    if (!nextRetryAt) await handleTerminalFailure(sub, delivery, `HTTP ${resp.status}`, failureInfo);
  } catch (err) {
    const durationMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    const permanent = isPermanentDeliveryFailure(msg);
    const nextRetryAt = permanent ? null : computeNextRetryAt(attempt);
    const errorMessage = permanent ? `${msg}（配置错误，不再重试）` : msg;
    const updated = await updateDeliveryAfterAttempt(
      deliveryId,
      {
        status: nextRetryAt ? 'retrying' : 'failed',
        errorMessage: errorMessage.slice(0, 1024),
        durationMs,
        nextRetryAt,
        finishedAt: nextRetryAt ? null : new Date(),
      },
      attempt,
      tenantId,
      delivery.leaseToken,
    );
    if (!updated) return false;
    const failureInfo = await noteSubscriptionAttemptFailure(sub, delivery);
    if (!nextRetryAt) await handleTerminalFailure(sub, delivery, errorMessage.slice(0, 1024), failureInfo);
  }
  return true;
}
