/** Persist trusted domain events and keep their analytics receipt in the same transaction. */
import { createHash, randomUUID } from 'node:crypto';
import { db } from '../../db';
import type { DbTransaction } from '../../db/types';
import { rememberTransactionEffect } from '../../lib/transaction-effects';
import { loadSettingsEntry } from '../../lib/settings';
import { getIngestPolicy } from './analytics-settings.service';
import { userEvents } from '../../db/schema';
import type {
  AnalyticsEnvironment,
  AnalyticsEventSource,
  AnalyticsIdentityType,
  TrackEventInput,
} from '@zenith/shared/analytics';
import { ANALYTICS_PROPERTIES_MAX_BYTES } from '@zenith/shared/analytics';
import { isPlainObject, jsonByteLength, jsonDepth, type SubjectRef } from '@zenith/shared/core';
import { publishEventInTx } from '../../lib/domain-events';
import { formatDate, parseDateTimeInput } from '../../lib/datetime';
import { evaluateEvents, recordSchemaIssues } from './analytics-governance.service';
import { touchEventMeta } from './analytics-event-meta.service';
import { upsertUserProfilesBatch, type ProfileUpsertInput } from './analytics-profile.service';
import { invalidateAnalyticsRollupDates } from './analytics-rollup.service';
import logger from '../../lib/logger';

const DEFAULT_SERVER_APP_ID = 'server';
const PROPERTIES_MAX_KEYS = 50;
const PROPERTIES_MAX_DEPTH = 6;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 非 UUID 的稳定 eventId（如支付 outbox 的 `payment-outbox-{id}`）→ 确定性 UUID。
 * outbox 是 at-least-once 投递：任何订阅者失败都会导致整行重投，若此处每次重新
 * randomUUID() 则 user_events.event_id 唯一索引的跨投递去重完全失效、产生重复事件行。
 * SHA-256 截取 16 字节并打上 v5/RFC4122 标记位，同一稳定 ID 永远映射到同一 UUID。
 */
function deriveDeterministicUuid(stableId: string): string {
  const bytes = createHash('sha256').update(`zenith:analytics-server-event:${stableId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface TrackServerEventInput {
  /** 语义事件名，务必来自 shared `ANALYTICS_SEMANTIC_EVENT_NAMES`，禁止裸字符串拼写 */
  eventName: string;
  /** 来源事件总线的稳定 eventId（payment/workflow 均自带），未传时生成随机 UUID */
  eventId?: string;
  /** 业务发生时间；未传使用当前时间，不对偏差做客户端式限制（服务端时间天然可信） */
  occurredAt?: string | Date;
  tenantId?: number | null;
  userId?: number | null;
  memberId?: number | null;
  /** 展示名（用户名/会员昵称等），仅用于画像展示，不参与身份判定 */
  displayName?: string | null;
  /** 应用标识，默认 'server'；多来源服务端进程可用于区分（如未来拆分微服务） */
  appId?: string;
  /** 属性袋：调用点只应传白名单标量字段，禁止整对象/凭据 */
  properties?: Record<string, unknown> | null;
}

/** Store the analytics source fact atomically with the owning business write. */
export async function publishAnalyticsFactWithin(
  tx: DbTransaction,
  input: TrackServerEventInput & { tenantId: number | null },
  subject: SubjectRef,
  operationId: string,
) {
  return publishEventInTx(tx, {
    domain: 'analytics',
    eventType: input.eventName,
    tenantId: input.tenantId,
    businessKey: `${input.eventName}:${operationId}`,
    orderingKey: `${subject.type}:${subject.key}`,
    subjectRefs: [subject],
    payload: {
      memberId: input.memberId ?? null,
      userId: input.userId ?? null,
      appId: input.appId ?? null,
      properties: input.properties ?? null,
    },
    occurredAt: parseDateTimeInput(input.occurredAt ?? null) ?? undefined,
  });
}

/**
 * 属性袋安全裁剪：键数 / 序列化字节数 / 嵌套深度超限则整体丢弃为 null（而非抛错或截断半条数据），
 * 约束口径与客户端采集的 `boundedJsonRecord('事件属性', 50, ANALYTICS_PROPERTIES_MAX_BYTES)` 一致。
 */
function sanitizeServerProperties(
  properties: Record<string, unknown> | null | undefined,
  eventName: string,
): Record<string, unknown> | null {
  if (properties == null) return null;
  if (!isPlainObject(properties)) {
    logger.warn('[analytics-server-events] properties 非普通对象，已丢弃', { eventName });
    return null;
  }
  const keyCount = Object.keys(properties).length;
  if (keyCount > PROPERTIES_MAX_KEYS) {
    logger.warn('[analytics-server-events] properties 键数超限，已丢弃', { eventName, keyCount });
    return null;
  }
  if (jsonDepth(properties) > PROPERTIES_MAX_DEPTH) {
    logger.warn('[analytics-server-events] properties 嵌套层级超限，已丢弃', { eventName });
    return null;
  }
  if (jsonByteLength(properties) > ANALYTICS_PROPERTIES_MAX_BYTES) {
    logger.warn('[analytics-server-events] properties 序列化体积超限，已丢弃', { eventName });
    return null;
  }
  return properties;
}

/** 无归属人的系统事件参加事件计数，不创建虚构访客。 */
function resolveServerDistinctId(memberId: number | null, userId: number | null): string | null {
  if (memberId != null) return `m:${memberId}`.slice(0, 64);
  if (userId != null) return `u:${userId}`.slice(0, 64);
  return null;
}

/** 采集环境：shared AnalyticsEnvironment 仅支持 3 值，NODE_ENV 非 production 一律归为 development */
function resolveServerEnvironment(): AnalyticsEnvironment {
  return process.env.NODE_ENV === 'production' ? 'production' : 'development';
}

function resolveServerSdkVersion(): string | null {
  return process.env.npm_package_version ?? null;
}

/** `/server` 或 `/server/<domain>`，domain 取 eventName 第一个 `.` 分段前缀（payment/workflow/member）*/
function resolveServerPagePath(eventName: string): string {
  const domain = eventName.split('.')[0];
  return domain ? `/server/${domain}` : '/server';
}

function prepareServerEvent(input: TrackServerEventInput) {
  const appId = input.appId?.trim() || DEFAULT_SERVER_APP_ID;
  // UUID 直接复用；非 UUID 的稳定 ID 确定性派生（跨重投幂等）；未提供才随机生成
  const eventId = input.eventId
    ? UUID_PATTERN.test(input.eventId)
      ? input.eventId
      : deriveDeterministicUuid(input.eventId)
    : randomUUID();
  // 会员 / 管理员身份互斥：同时传入时以会员身份为准，避免服务端事件归属到两种身份
  const memberId = input.memberId ?? null;
  const userId = memberId != null ? null : (input.userId ?? null);
  const tenantId = input.tenantId ?? null;
  const source: AnalyticsEventSource = 'server';
  const environment = resolveServerEnvironment();
  const distinctId = resolveServerDistinctId(memberId, userId);
  const occurredAt = parseDateTimeInput(input.occurredAt ?? null) ?? undefined;
  const properties = sanitizeServerProperties(input.properties, input.eventName);

  // 复用 Tracking Plan 治理：全局屏蔽 / 租户禁用 / 严格模式 schema 校验与 web 采集语义一致
  const governanceInput: TrackEventInput = {
    eventId,
    sessionId: eventId, // 仅满足治理入参契约（min 1）；落库行 sessionId 为 null，见下
    distinctId: distinctId ?? undefined,
    eventType: 'custom',
    eventName: input.eventName,
    pagePath: resolveServerPagePath(input.eventName),
    properties: properties ?? undefined,
    source,
    appId,
    environment,
  };

  const identityType: AnalyticsIdentityType = memberId != null ? 'member' : userId != null ? 'admin' : 'anonymous';
  const displayName = input.displayName ?? null;

  const row = {
    eventId,
    tenantId,
    distinctId,
    userId,
    username: displayName,
    // 服务端事件无会话语义，必须落 null：概览/趋势/rollup 的会话数用 COUNT(DISTINCT session_id)
    // 统计（NULL 不计入），若复用 eventId 会导致每个服务端事件虚增一个"会话"
    sessionId: null,
    eventType: 'custom' as const,
    eventName: input.eventName,
    pagePath: resolveServerPagePath(input.eventName),
    properties: properties ?? null,
    source,
    appId,
    environment,
    sdkVersion: resolveServerSdkVersion(),
    memberId,
    ...(occurredAt ? { createdAt: occurredAt } : {}),
  };

  return { row, governanceInput, identityType, occurredAt };
}

/**
 * 持久化领域事件消费者传入其事务，任何写入失败交由事件消费者重试。
 */
export async function persistServerEvent(input: TrackServerEventInput, transaction?: DbTransaction): Promise<void> {
  const persist = async () => {
    if (!input.eventName) {
      logger.warn('[analytics-server-events] 缺少 eventName，已忽略');
      return;
    }
    const tenantId = input.tenantId ?? null;
    const policy = transaction
      ? (await loadSettingsEntry(transaction, 'analytics', tenantId)).effective
      : await getIngestPolicy(tenantId);
    if (!policy.enabled) return;
    const { row, governanceInput, identityType, occurredAt } = prepareServerEvent(input);
    const { eventId, distinctId, userId, memberId, username: displayName, source, appId, environment } = row;
    const { accepted, pendingSchemaIssues } = await evaluateEvents([governanceInput], tenantId, transaction);
    if (accepted.length === 0) return;
    row.properties = accepted[0].properties ?? null;

    const write = async (tx: DbTransaction) => {
      const insertedRows = await tx
        .insert(userEvents)
        .values(row)
        .onConflictDoNothing({ target: userEvents.eventId })
        .returning({ eventId: userEvents.eventId });
      if (insertedRows.length === 0) return false; // 幂等命中：已存在同 eventId 事件，其余落库动作全部跳过

      if (occurredAt && formatDate(occurredAt) < formatDate(new Date())) {
        await invalidateAnalyticsRollupDates(tx, tenantId, [formatDate(occurredAt)]);
      }
      if (!distinctId) return true;
      const profileInput: ProfileUpsertInput = {
        tenantId,
        distinctId,
        identityType,
        userId,
        memberId,
        displayName,
        firstSeenAt: occurredAt,
        lastSeenAt: occurredAt,
        properties: { source, appId, environment },
      };
      await upsertUserProfilesBatch(tx, [profileInput]);
      return true;
    };
    const inserted = transaction ? await write(transaction) : await db.transaction(write);
    if (!inserted) return;

    const afterCommit = async () => {
      await Promise.allSettled(
        pendingSchemaIssues.map((p) => recordSchemaIssues(p.tenantId, input.eventName, p.issues)),
      );
      await touchEventMeta([governanceInput], tenantId).catch(() => {
        /* ignore */
      });
    };
    if (transaction) rememberTransactionEffect(transaction, eventId, afterCommit);
    else await afterCommit();
  };
  if (transaction) await persist();
  else
    await persist().catch((err: unknown) => {
      logger.error('[analytics-server-events] persistServerEvent 失败', { eventName: input.eventName, err });
    });
}

/** Persist a bounded cohort and its profile rollups in the delivery transaction. */
export async function persistServerEventsWithin(
  inputs: readonly TrackServerEventInput[],
  tx: DbTransaction,
): Promise<void> {
  const groups = new Map<number | null, TrackServerEventInput[]>();
  for (const input of inputs) {
    const tenantId = input.tenantId ?? null;
    const group = groups.get(tenantId) ?? [];
    group.push(input);
    groups.set(tenantId, group);
  }
  for (const [tenantId, group] of groups) {
    const policy = (await loadSettingsEntry(tx, 'analytics', tenantId)).effective;
    if (!policy.enabled) continue;
    const prepared = new Map(
      group
        .filter((item) => item.eventName)
        .map((input) => {
          const event = prepareServerEvent(input);
          return [event.row.eventId, event];
        }),
    );
    const { accepted, pendingSchemaIssues } = await evaluateEvents(
      [...prepared.values()].map((event) => event.governanceInput),
      tenantId,
      tx,
    );
    if (!accepted.length) continue;
    const inserted = await tx
      .insert(userEvents)
      .values(
        accepted.map((event) => ({
          ...prepared.get(event.eventId!)!.row,
          properties: event.properties ?? null,
        })),
      )
      .onConflictDoNothing({ target: userEvents.eventId })
      .returning({ eventId: userEvents.eventId });
    if (!inserted.length) continue;
    const insertedIds = new Set(inserted.map((row) => row.eventId));
    const profiles = new Map<string, ProfileUpsertInput>();
    const today = formatDate(new Date());
    const earlierDates = new Set<string>();
    for (const event of accepted) {
      if (!insertedIds.has(event.eventId!)) continue;
      const { row, identityType, occurredAt } = prepared.get(event.eventId!)!;
      if (occurredAt) {
        const date = formatDate(occurredAt);
        if (date < today) earlierDates.add(date);
      }
      if (!row.distinctId) continue;
      const at = occurredAt ?? new Date();
      const previous = profiles.get(row.distinctId);
      profiles.set(row.distinctId, {
        tenantId,
        distinctId: row.distinctId,
        identityType,
        userId: row.userId,
        memberId: row.memberId,
        displayName: row.username ?? previous?.displayName ?? null,
        firstSeenAt: previous?.firstSeenAt && previous.firstSeenAt < at ? previous.firstSeenAt : at,
        lastSeenAt: previous?.lastSeenAt && previous.lastSeenAt > at ? previous.lastSeenAt : at,
        properties: { source: row.source, appId: row.appId, environment: row.environment },
      });
    }
    if (earlierDates.size) await invalidateAnalyticsRollupDates(tx, tenantId, [...earlierDates]);
    await upsertUserProfilesBatch(
      tx,
      [...profiles.values()].sort((a, b) => a.distinctId.localeCompare(b.distinctId)),
    );
    rememberTransactionEffect(tx, 'analytics-batch:' + inserted[0].eventId, async () => {
      await Promise.allSettled(
        pendingSchemaIssues
          .filter((issue) => insertedIds.has(issue.event.eventId!))
          .map((issue) => recordSchemaIssues(issue.tenantId, issue.event.eventName ?? '', issue.issues)),
      );
      const newEvents = accepted
        .filter((event) => insertedIds.has(event.eventId!))
        .map((event) => prepared.get(event.eventId!)!.governanceInput);
      await touchEventMeta(newEvents, tenantId).catch(() => undefined);
    });
  }
}

/**
 * 服务端权威事件埋点入口：调用立即返回，实际持久化异步执行且永不抛出。
 * 业务代码应在事务/关键操作成功返回前调用（best-effort，不影响主流程）。
 */
export function trackServerEvent(input: TrackServerEventInput): void {
  queueMicrotask(() => {
    void persistServerEvent(input).catch((err) => {
      logger.error('[analytics-server-events] trackServerEvent 未捕获异常', { eventName: input.eventName, err });
    });
  });
}
