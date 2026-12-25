import { and, eq, gte, lt, desc, inArray, isNull, ne, or } from 'drizzle-orm';
import { buildListResult, listRows } from '../../lib/list-query';
import { requireFirstRow } from '../../lib/db-assert';
import { db } from '../../db';
import {
  errorAlertRules,
  errorAlertLogs,
  errorEvents,
  errorGroups,
  notificationOutbox,
  notificationDispatches,
} from '../../db/schema';
import type { ErrorAlertRuleRow, ErrorAlertLogRow } from '../../db/schema';
import { frontendErrorContract, errorAlertLogSchema } from '@zenith/shared/analytics';
import type {
  CreateErrorAlertRuleInput,
  UpdateErrorAlertRuleInput,
  ErrorType,
  ErrorLevel,
  AnalyticsEventSource,
} from '@zenith/shared/analytics';
import { tenantScope, currentCreateTenantId } from '../../lib/tenant';
import { buildWhere, nullableEq, withPagination } from '../../lib/where-helpers';
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { validateAlertDelivery } from '../../lib/alert-validation';
import { enqueueAlertWithin } from '../../lib/alert-dispatch';
import { processNotificationOutbox } from '../messaging/notification-outbox.service';
import type { DbExecutor } from '../../db/types';
import { escapeHtml } from '@zenith/shared/core';
import type { PaginationQuery, QueryOutputOf } from '@zenith/shared/core';
import { pickEntity } from '../../lib/entity-map';
import { deferTransactionEffectIfActive } from '../../lib/transaction-effects';

export function mapRule(row: ErrorAlertRuleRow) {
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    errorType: row.errorType,
    level: row.level,
    condition: row.condition,
    thresholdCount: row.thresholdCount,
    windowMinutes: row.windowMinutes,
    channels: row.channels ?? [],
    webhookUrl: row.webhookUrl,
    recipients: row.recipients ?? [],
    enabled: row.enabled,
    lastTriggeredAt: formatNullableDateTime(row.lastTriggeredAt),
    ...formatTimestamps(row),
  };
}

export type AlertRuleListQuery = PaginationQuery;
/** 前端错误页只管理浏览器端规则（source 为空或 web_*）；服务端规则归异常日志页 */
export async function listAlertRules(q: AlertRuleListQuery) {
  const { page, pageSize } = q;
  const where = buildWhere(
    or(isNull(errorAlertRules.source), ne(errorAlertRules.source, 'server')),
    tenantScope(errorAlertRules),
  );
  return listRows({
    page: page,
    pageSize: pageSize,
    table: errorAlertRules,
    where,
    orderBy: [desc(errorAlertRules.id)],
    map: mapRule,
  });
}

export async function ensureRuleExists(id: number) {
  return requireFirstRow(
    db
      .select()
      .from(errorAlertRules)
      .where(buildWhere(eq(errorAlertRules.id, id), tenantScope(errorAlertRules)))
      .limit(1),
    '告警规则不存在',
  );
}

export async function createAlertRule(input: CreateErrorAlertRuleInput) {
  validateAlertDelivery({
    enabled: input.enabled ?? true,
    channels: input.channels ?? [],
    webhookUrl: input.webhookUrl ?? null,
    recipients: input.recipients ?? [],
  });
  const [row] = await db
    .insert(errorAlertRules)
    .values({
      tenantId: currentCreateTenantId(),
      name: input.name,
      source: input.source ?? null,
      errorType: input.errorType ?? null,
      level: input.level ?? null,
      condition: input.condition ?? 'threshold',
      thresholdCount: input.thresholdCount ?? 10,
      windowMinutes: input.windowMinutes ?? 60,
      channels: input.channels ?? [],
      webhookUrl: input.webhookUrl ?? null,
      recipients: input.recipients ?? [],
      enabled: input.enabled ?? true,
    })
    .returning();
  return mapRule(row);
}

export async function updateAlertRule(id: number, input: UpdateErrorAlertRuleInput) {
  const current = await ensureRuleExists(id);
  validateAlertDelivery({
    enabled: input.enabled ?? current.enabled,
    channels: input.channels ?? current.channels ?? [],
    webhookUrl: input.webhookUrl === undefined ? current.webhookUrl : input.webhookUrl,
    recipients: input.recipients ?? current.recipients ?? [],
  });
  const [row] = await db
    .update(errorAlertRules)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(input.errorType !== undefined ? { errorType: input.errorType } : {}),
      ...(input.level !== undefined ? { level: input.level } : {}),
      ...(input.condition !== undefined ? { condition: input.condition } : {}),
      ...(input.thresholdCount !== undefined ? { thresholdCount: input.thresholdCount } : {}),
      ...(input.windowMinutes !== undefined ? { windowMinutes: input.windowMinutes } : {}),
      ...(input.channels !== undefined ? { channels: input.channels } : {}),
      ...(input.webhookUrl !== undefined ? { webhookUrl: input.webhookUrl } : {}),
      ...(input.recipients !== undefined ? { recipients: input.recipients } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    })
    .where(eq(errorAlertRules.id, id))
    .returning();
  return mapRule(row);
}

export async function deleteAlertRule(id: number) {
  await ensureRuleExists(id);
  await db.delete(errorAlertRules).where(eq(errorAlertRules.id, id));
}

// ─── 告警评估（cron 定时保底 + 错误上报实时联动）─────────────────────────────
/** 规则作用域（来源 / 错误类型 / 级别 / 租户归属：null → IS NULL），事件表与分组表共用同一组列名 */
function ruleScopeConditions(rule: ErrorAlertRuleRow, table: typeof errorEvents | typeof errorGroups) {
  return [
    rule.source ? eq(table.source, rule.source) : undefined,
    rule.errorType ? eq(table.errorType, rule.errorType) : undefined,
    rule.level ? eq(table.level, rule.level) : undefined,
    nullableEq(table.tenantId, rule.tenantId),
  ];
}

async function recordAlert(
  tx: DbExecutor,
  rule: ErrorAlertRuleRow,
  detail: string,
  source: 'cron' | 'realtime' | 'test',
) {
  const queued = await enqueueAlertWithin(tx, rule, {
    eventKey: 'ops.error.alert',
    vars: { ruleName: rule.name, detail },
    html: `<h3>错误监控告警</h3><p><b>规则：</b>${escapeHtml(rule.name)}</p><p><b>详情：</b>${escapeHtml(detail)}</p>`,
    inAppType: 'error',
    webhookBody: {
      type: 'error_alert',
      rule: rule.name,
      detail,
      condition: rule.condition,
      timestamp: formatDateTime(new Date()),
    },
    logTag: 'ErrorAlert',
  });
  const outboxId = 'outboxId' in queued ? queued.outboxId : null;
  await tx.insert(errorAlertLogs).values({
    tenantId: rule.tenantId,
    ruleId: rule.id,
    ruleName: rule.name,
    condition: rule.condition,
    detail,
    channels: rule.channels ?? [],
    source,
    outboxId,
    dispatchStatus: 'result' in queued ? queued.result.status : 'pending',
    dispatchError: 'result' in queued ? queued.result.error?.slice(0, 500) : null,
  });
  return outboxId;
}

/** 规则去抖、触发历史和待投递通知一起提交。 */
async function tryTriggerAlert(rule: ErrorAlertRuleRow, detail: string, source: 'cron' | 'realtime'): Promise<boolean> {
  const debounceBefore = new Date(Date.now() - rule.windowMinutes * 60_000);
  const result = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(errorAlertRules)
      .set({ lastTriggeredAt: new Date() })
      .where(
        and(
          eq(errorAlertRules.id, rule.id),
          eq(errorAlertRules.enabled, true),
          or(isNull(errorAlertRules.lastTriggeredAt), lt(errorAlertRules.lastTriggeredAt, debounceBefore)),
        ),
      )
      .returning();
    if (!claimed) return null;
    return { outboxId: await recordAlert(tx, claimed, detail, source) };
  });
  if (result?.outboxId) await processNotificationOutbox(result.outboxId);
  return result !== null;
}

/** 评估单条规则是否命中（不含去抖/分发）。 */
async function evaluateRule(rule: ErrorAlertRuleRow, now: number): Promise<{ hit: boolean; detail: string }> {
  const windowStart = new Date(now - rule.windowMinutes * 60_000);
  const evWhere = buildWhere(gte(errorEvents.createdAt, windowStart), ...ruleScopeConditions(rule, errorEvents));

  if (rule.condition === 'threshold') {
    const c = await db.$count(errorEvents, evWhere);
    if (c >= rule.thresholdCount)
      return { hit: true, detail: `${rule.windowMinutes} 分钟内发生 ${c} 次错误，已达阈值 ${rule.thresholdCount}` };
  } else if (rule.condition === 'new_error') {
    const c = await db.$count(
      errorGroups,
      buildWhere(gte(errorGroups.firstSeenAt, windowStart), ...ruleScopeConditions(rule, errorGroups)),
    );
    if (c > 0) return { hit: true, detail: `${rule.windowMinutes} 分钟内新增 ${c} 类新错误` };
  } else if (rule.condition === 'spike') {
    const prevStart = new Date(now - rule.windowMinutes * 2 * 60_000);
    const prevWhere = buildWhere(
      gte(errorEvents.createdAt, prevStart),
      lt(errorEvents.createdAt, windowStart),
      ...ruleScopeConditions(rule, errorEvents),
    );
    const [cur, prev] = await Promise.all([db.$count(errorEvents, evWhere), db.$count(errorEvents, prevWhere)]);
    if (cur >= rule.thresholdCount && cur > prev * 2)
      return { hit: true, detail: `错误激增：当前周期 ${cur} 次，上一周期 ${prev} 次` };
  }
  return { hit: false, detail: '' };
}

/** 上次触发距今不足一个窗口则无需评估（便宜的预筛，正式去抖在 tryTriggerAlert）。 */
function withinDebounce(rule: ErrorAlertRuleRow, now: number): boolean {
  return rule.lastTriggeredAt != null && now - rule.lastTriggeredAt.getTime() < rule.windowMinutes * 60_000;
}

export async function evaluateAlerts(): Promise<{ evaluated: number; triggered: number }> {
  const rules = await db.select().from(errorAlertRules).where(eq(errorAlertRules.enabled, true));
  const now = Date.now();

  // 规则间相互独立：并行评估，避免串行累积多次 COUNT 往返
  const results = await Promise.all(
    rules.map(async (rule) => {
      if (withinDebounce(rule, now)) return false;
      const { hit, detail } = await evaluateRule(rule, now);
      if (!hit) return false;
      return tryTriggerAlert(rule, detail, 'cron');
    }),
  );

  return { evaluated: rules.length, triggered: results.filter(Boolean).length };
}

/**
 * 错误落库实时联动：仅评估与该错误（来源 / 类型 / 等级 / 租户）匹配的启用规则，
 * new_error 条件直接由 isNewGroup 短路，threshold/spike 复用窗口计数。
 * 由前端上报 reportError 与服务端采集器 flush 异步调用（best-effort），cron 仍作保底。
 */
export async function evaluateAlertsForError(input: {
  tenantId: number | null;
  source: AnalyticsEventSource;
  errorType: ErrorType;
  level: ErrorLevel;
  isNewGroup: boolean;
}): Promise<void> {
  const rules = await db.select().from(errorAlertRules).where(eq(errorAlertRules.enabled, true));
  const now = Date.now();
  const matched = rules.filter(
    (rule) =>
      (rule.source == null || rule.source === input.source) &&
      (rule.errorType == null || rule.errorType === input.errorType) &&
      (rule.level == null || rule.level === input.level) &&
      (rule.tenantId ?? null) === (input.tenantId ?? null),
  );

  await Promise.all(
    matched.map(async (rule) => {
      if (withinDebounce(rule, now)) return;
      if (rule.condition === 'new_error') {
        if (!input.isNewGroup) return;
        await tryTriggerAlert(rule, '出现新类型错误（实时检测）', 'realtime');
        return;
      }
      const { hit, detail } = await evaluateRule(rule, now);
      if (hit) await tryTriggerAlert(rule, detail, 'realtime');
    }),
  );
}

/** 实时告警监听注册见 `lib/error-alert-listener.ts`（按需加载本服务）。 */

/**
 * 测试发送告警通知：验证渠道配置，不影响去抖状态（lastTriggeredAt），
 * 历史记录 source='test' 便于区分。
 */
export async function testAlertRule(id: number): Promise<void> {
  const rule = await ensureRuleExists(id);
  const detail = '这是一条测试告警消息，用于验证通知渠道配置是否可用';
  const outboxId = await db.transaction((tx) => recordAlert(tx, rule, detail, 'test'));
  if (outboxId) {
    if (
      !deferTransactionEffectIfActive(`error-alert-test:${outboxId}`, async () => processNotificationOutbox(outboxId))
    ) {
      await processNotificationOutbox(outboxId);
    }
  }
}

// ─── 告警触发历史 ─────────────────────────────────────────────────────────────
export function mapAlertLog(row: ErrorAlertLogRow) {
  return pickEntity(errorAlertLogSchema, row, {
    channels: row.channels ?? [],
  });
}

export async function listAlertLogs(q: QueryOutputOf<typeof frontendErrorContract.alertLogs>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    q.ruleId != null ? eq(errorAlertLogs.ruleId, q.ruleId) : undefined,
    tenantScope(errorAlertLogs),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(errorAlertLogs, where),
    rows: async () => {
      const logs = await withPagination(
        db.select().from(errorAlertLogs).where(where).orderBy(desc(errorAlertLogs.id)).$dynamic(),
        page,
        pageSize,
      );
      const ids = logs.flatMap((row) => (row.outboxId ? [row.outboxId] : []));
      const [outboxRows, decisions] = ids.length
        ? await Promise.all([
            db
              .select({
                id: notificationOutbox.id,
                status: notificationOutbox.status,
                lastError: notificationOutbox.lastError,
              })
              .from(notificationOutbox)
              .where(inArray(notificationOutbox.id, ids)),
            db
              .select({
                outboxId: notificationDispatches.outboxId,
                channel: notificationDispatches.channel,
                decision: notificationDispatches.decision,
                reason: notificationDispatches.reasonCode,
              })
              .from(notificationDispatches)
              .where(inArray(notificationDispatches.outboxId, ids)),
          ])
        : [[], []];
      const byOutbox = new Map(outboxRows.map((row) => [row.id, row]));
      return logs.map((log) => {
        const base = mapAlertLog(log);
        const outbox = log.outboxId ? byOutbox.get(log.outboxId) : undefined;
        if (!outbox || outbox.status === 'pending') return base;
        if (outbox.status === 'failed')
          return { ...base, dispatchStatus: 'failed' as const, dispatchError: outbox.lastError };
        const attempts = decisions.filter((decision) => decision.outboxId === outbox.id);
        const delivered = new Set(
          attempts
            .filter((item) => item.decision === 'sent' || item.decision === 'deduped')
            .map((item) => item.channel),
        );
        const failed = attempts.some((item) => item.decision === 'failed');
        const deferred = attempts.some((item) => item.decision === 'deferred');
        const dispatchStatus =
          delivered.size === log.channels.length
            ? 'success'
            : deferred
              ? 'pending'
              : delivered.size
                ? 'partial'
                : failed
                  ? 'failed'
                  : 'skipped';
        return {
          ...base,
          dispatchStatus,
          dispatchError:
            attempts
              .filter((item) => item.reason && item.decision === 'failed')
              .map((item) => item.reason)
              .join('、') || null,
        } as typeof base;
      });
    },
    map: (row) => row,
  });
}
