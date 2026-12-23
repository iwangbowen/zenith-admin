import {
  workflowEventSubscriptionContract,
  workflowEventSubscriptionSchema,
  workflowEventDeliveryState,
  isWorkflowSubscriptionConnector,
  isWorkflowSubscriptionUrl,
  resolveWorkflowSubscriptionSecret,
} from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { randomBytes, randomUUID } from 'node:crypto';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import { workflowEventSubscriptions, workflowDefinitions, workflowJobExecutions, workflowJobs } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import { inheritedTenantCondition, tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { buildWhere, dateRangeConditions, keywordCondition, nullableEq, withPagination } from '../../lib/where-helpers';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { buildListResult } from '../../lib/list-query';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { pickEntity } from '../../lib/entity-map';
import { decryptSecret, encryptSecret } from '../../lib/secret-crypto';
import { assertSafeWorkflowUrl, buildConnectorUrl, workflowHttpPost } from '../../lib/workflow-outbound';
import { payloadRecord, payloadString } from './payload-utils';
import { countJobExecutions, jobExecutionsWithJob } from './workflow-job-execution-helpers';
import { signHmac } from '../../lib/workflow-jobs/handlers/shared';
import { enqueueJob, retryJob, scheduleJobPickup } from '../../lib/workflow-jobs/engine';
import { invokeConnector, getConnectorRowById, ensureConnector } from './workflow-connectors.service';
import type {
  WorkflowEventType,
  CreateWorkflowEventSubscriptionInput,
  UpdateWorkflowEventSubscriptionInput,
} from '@zenith/shared/workflow';
import { maskSecret } from '@zenith/shared/core';

/** 订阅密钥展示：保留头尾 4 位（`@zenith/shared/core` 默认口径），空值返回 null */
function maskSubscriptionSecret(secret: string | null | undefined): string | null {
  return secret ? maskSecret(secret) : null;
}

/** 解密订阅密钥（AES-256-GCM 存储；解密失败按无密钥处理并保底不抛错） */
export function decryptSubscriptionSecret(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  try {
    return decryptSecret(encrypted);
  } catch {
    return null;
  }
}

/** Never silently turn an HMAC subscription into an unsigned request. */
export function requireSubscriptionSigningSecret(encrypted: string | null | undefined): string {
  const secret = decryptSubscriptionSecret(encrypted);
  if (!secret?.trim()) throw new Error('HMAC 签名密钥缺失或无法解密，已拒绝发送；请编辑保存订阅重新生成密钥');
  return secret;
}

async function assertSubscriptionTarget(url: string, connectorId: number | null): Promise<void> {
  if (!isWorkflowSubscriptionUrl(url, connectorId)) {
    throw new HTTPException(400, {
      message: '未选择连接器时必须填写完整的 HTTP/HTTPS 地址；清除连接器前请先修改相对路径',
    });
  }
  if (connectorId === null) {
    await assertSafeWorkflowUrl(url);
    return;
  }
  const connector = await ensureConnector(connectorId);
  if (!isWorkflowSubscriptionConnector(connector.type)) {
    throw new HTTPException(400, { message: '事件订阅仅支持 HTTP 或 Webhook 连接器，其他类型不会保留完整事件 JSON' });
  }
  const config = (connector.config ?? {}) as Record<string, unknown>;
  if (typeof config.baseUrl !== 'string' || !config.baseUrl) {
    throw new HTTPException(400, { message: '事件订阅连接器缺少基础地址' });
  }
  let target: string;
  try {
    target = buildConnectorUrl(config.baseUrl, url, (config.query ?? {}) as Record<string, string>);
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : '连接器投递地址无效' });
  }
  await assertSafeWorkflowUrl(target);
}

function subscriptionSecretEncrypted(
  mode: 'hmacSha256' | 'none',
  supplied?: string | null,
  previousEncrypted?: string | null,
): string | null {
  const previous = decryptSubscriptionSecret(previousEncrypted);
  const secret = resolveWorkflowSubscriptionSecret(mode, supplied, previous, () =>
    randomBytes(32).toString('base64url'),
  );
  if (secret === previous && previousEncrypted) return previousEncrypted;
  return secret ? encryptSecret(secret) : null;
}

function parseHeaders(raw: string | null | undefined): Record<string, string> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const out: Record<string, string> = {};
      for (const [k, vv] of Object.entries(v)) {
        if (typeof vv === 'string') out[k] = vv;
      }
      return Object.keys(out).length ? out : null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function mapSubscription(row: typeof workflowEventSubscriptions.$inferSelect, definitionName?: string | null) {
  return pickEntity(workflowEventSubscriptionSchema, row, {
    definitionName: definitionName ?? null,
    events: (Array.isArray(row.events) ? row.events : []) as WorkflowEventType[],
    secretMasked: maskSubscriptionSecret(decryptSubscriptionSecret(row.secretEncrypted)),
    headers: parseHeaders(row.headers),
  });
}

/** 按 id 定位当前租户可见的订阅 */
function findSubscription(id: number) {
  return buildWhere(eq(workflowEventSubscriptions.id, id), tenantCondition(workflowEventSubscriptions, currentUser()));
}

export async function ensureSubscriptionExists(id: number) {
  return requireFirstRow(
    db.select().from(workflowEventSubscriptions).where(findSubscription(id)).limit(1),
    '事件订阅不存在',
  );
}

export async function listSubscriptions(q: QueryOutputOf<typeof workflowEventSubscriptionContract.list>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    tenantCondition(workflowEventSubscriptions, currentUser()),
    keywordCondition(q.keyword, [workflowEventSubscriptions.name, workflowEventSubscriptions.url], 'ilike'),
    q.definitionId !== undefined ? nullableEq(workflowEventSubscriptions.definitionId, q.definitionId) : undefined,
    q.enabled !== undefined ? eq(workflowEventSubscriptions.enabled, q.enabled) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowEventSubscriptions, where),
    rows: () =>
      withPagination(
        db
          .select({
            sub: workflowEventSubscriptions,
            definitionName: workflowDefinitions.name,
          })
          .from(workflowEventSubscriptions)
          .leftJoin(workflowDefinitions, eq(workflowEventSubscriptions.definitionId, workflowDefinitions.id))
          .where(where)
          .orderBy(
            ...(q.sortBy
              ? [
                  sql`${q.sortOrder === 'asc' ? asc(workflowEventSubscriptions[q.sortBy]) : desc(workflowEventSubscriptions[q.sortBy])} nulls last`,
                  desc(workflowEventSubscriptions.id),
                ]
              : [desc(workflowEventSubscriptions.id)]),
          )
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => mapSubscription(r.sub, r.definitionName),
  });
}

export async function getSubscription(id: number) {
  const row = await ensureSubscriptionExists(id);
  let definitionName: string | null = null;
  if (row.definitionId) {
    const [d] = await db
      .select({ name: workflowDefinitions.name })
      .from(workflowDefinitions)
      .where(eq(workflowDefinitions.id, row.definitionId))
      .limit(1);
    definitionName = d?.name ?? null;
  }
  return mapSubscription(row, definitionName);
}

export async function getSubscriptionBeforeAudit(id: number) {
  return getSubscription(id).catch((err) => {
    if (err instanceof HTTPException && err.status === 404) return null;
    throw err;
  });
}

export async function getSubscriptionSecret(id: number) {
  const row = await ensureSubscriptionExists(id);
  return { id: row.id, secret: decryptSubscriptionSecret(row.secretEncrypted) };
}

export type UpsertSubscriptionInput = CreateWorkflowEventSubscriptionInput;

export async function createSubscription(input: UpsertSubscriptionInput) {
  if (input.events.length === 0) throw new HTTPException(400, { message: '至少订阅一个事件类型' });
  await assertSubscriptionTarget(input.url, input.connectorId ?? null);
  try {
    const user = currentUser();
    const [row] = await db
      .insert(workflowEventSubscriptions)
      .values({
        name: input.name,
        description: input.description ?? null,
        definitionId: input.definitionId ?? null,
        events: input.events,
        url: input.url,
        secretEncrypted: subscriptionSecretEncrypted(input.signMode ?? 'hmacSha256', input.secret),
        signMode: input.signMode ?? 'hmacSha256',
        headers: input.headers ? JSON.stringify(input.headers) : null,
        connectorId: input.connectorId ?? null,
        enabled: input.enabled ?? true,
        tenantId: getCreateTenantId(user),
      })
      .returning();
    return mapSubscription(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '订阅名称已存在');
  }
}

export async function updateSubscription(id: number, input: UpdateWorkflowEventSubscriptionInput) {
  const existing = await ensureSubscriptionExists(id);
  const nextConnectorId = input.connectorId !== undefined ? input.connectorId : existing.connectorId;
  const nextUrl = input.url !== undefined ? input.url : existing.url;
  await assertSubscriptionTarget(nextUrl, nextConnectorId);
  const nextMode = input.signMode ?? existing.signMode;
  const secretEncrypted = subscriptionSecretEncrypted(nextMode, input.secret, existing.secretEncrypted);
  const patch: Partial<typeof workflowEventSubscriptions.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.definitionId !== undefined) patch.definitionId = input.definitionId;
  if (input.events !== undefined) {
    if (input.events.length === 0) throw new HTTPException(400, { message: '至少订阅一个事件类型' });
    patch.events = input.events;
  }
  if (input.url !== undefined) patch.url = input.url;
  if (secretEncrypted !== existing.secretEncrypted) patch.secretEncrypted = secretEncrypted;
  if (input.signMode !== undefined) patch.signMode = input.signMode;
  if (input.headers !== undefined) patch.headers = input.headers ? JSON.stringify(input.headers) : null;
  if (input.connectorId !== undefined) patch.connectorId = input.connectorId;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (Object.keys(patch).length === 0) return mapSubscription(existing);
  try {
    const [row] = await db.update(workflowEventSubscriptions).set(patch).where(findSubscription(id)).returning();
    return mapSubscription(requireRow(row, '事件订阅不存在'));
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    rethrowPgUniqueViolation(err, '订阅名称已存在');
  }
}

export async function deleteSubscription(id: number) {
  await ensureSubscriptionExists(id);
  await db.delete(workflowEventSubscriptions).where(findSubscription(id));
}

export async function toggleSubscription(id: number, enabled: boolean) {
  return updateSubscription(id, { enabled });
}

/**
 * 内部 API：读取流程可用订阅，由事件消费者在本批内按事件类型匹配。
 */
export function findEnabledWorkflowSubscriptions(
  params: {
    definitionId: number;
    tenantId: number | null;
  },
  executor: DbExecutor,
) {
  const { definitionId, tenantId } = params;
  const tenantCond = inheritedTenantCondition(workflowEventSubscriptions.tenantId, tenantId);
  const defCond = or(
    isNull(workflowEventSubscriptions.definitionId),
    eq(workflowEventSubscriptions.definitionId, definitionId),
  )!;
  return executor
    .select()
    .from(workflowEventSubscriptions)
    .where(and(eq(workflowEventSubscriptions.enabled, true), tenantCond, defCond));
}

// ─── 投递记录 ──────────────────────────────────────────────────────────────

type WebhookDeliveryRow = {
  execution: typeof workflowJobExecutions.$inferSelect;
  job: typeof workflowJobs.$inferSelect;
  subscriptionName?: string | null;
  subscriptionEnabled: boolean | null;
  latestExecutionId: number;
  latestExecutionStatus: (typeof workflowJobExecutions.$inferSelect)['status'];
};

function payloadNumber(payload: unknown, key: string): number | null {
  const value = payloadRecord(payload)[key];
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function payloadWorkflowEvent(payload: unknown) {
  const value = payloadRecord(payload).payload ?? payloadRecord(payload).event ?? null;
  return value ?? null;
}

export function mapDelivery(row: WebhookDeliveryRow, subscriptionName?: string | null) {
  // webhook_delivery 作业 payload 形如 { subscriptionId, event }，事件类型/ID 取自嵌套 event
  const event = payloadRecord(payloadRecord(row.job.payload).event);
  const state = workflowEventDeliveryState({
    executionId: row.execution.id,
    executionStatus: row.execution.status,
    latestExecutionId: row.latestExecutionId,
    latestExecutionStatus: row.latestExecutionStatus,
    jobStatus: row.job.status,
    jobAttempts: row.job.attempts,
    subscriptionEnabled: row.subscriptionEnabled === true,
  });
  return {
    id: row.execution.id,
    jobId: row.job.id,
    subscriptionId: payloadNumber(row.job.payload, 'subscriptionId') ?? 0,
    subscriptionName: subscriptionName ?? row.subscriptionName ?? null,
    instanceId: row.job.instanceId ?? null,
    taskId: row.job.taskId ?? null,
    eventId:
      (typeof event.eventId === 'string' ? event.eventId : null) ??
      payloadString(row.job.payload, 'eventId') ??
      row.job.idempotencyKey ??
      String(row.job.id),
    eventType:
      (typeof event.type === 'string' ? event.type : null) ??
      payloadString(row.job.payload, 'eventType') ??
      'workflow.event',
    payload: payloadWorkflowEvent(row.job.payload),
    attempt: row.execution.attempt,
    ...state,
    requestUrl: row.execution.requestUrl,
    requestHeaders: null,
    responseStatus: row.execution.responseStatus,
    responseBody: row.execution.responseBody,
    errorMessage: row.execution.errorMessage,
    durationMs: row.execution.durationMs,
    nextRetryAt: state.jobStatus === 'retrying' ? formatNullableDateTime(row.job.runAt) : null,
    startedAt: formatNullableDateTime(row.execution.startedAt),
    finishedAt: formatNullableDateTime(row.execution.finishedAt),
    tenantId: row.execution.tenantId ?? row.job.tenantId,
    createdAt: formatDateTime(row.execution.createdAt),
  };
}

const latestExecutionAlias = 'event_delivery_latest_execution';
const latestExecution = alias(workflowJobExecutions, latestExecutionAlias);
const latestExecutionId = sql<number>`(select ${latestExecution.id} from ${workflowJobExecutions} as ${sql.identifier(latestExecutionAlias)} where ${latestExecution.jobId} = ${workflowJobs.id} order by ${latestExecution.id} desc limit 1)`;
const latestExecutionStatus = sql<
  (typeof workflowJobExecutions.$inferSelect)['status']
>`(select ${latestExecution.status} from ${workflowJobExecutions} as ${sql.identifier(latestExecutionAlias)} where ${latestExecution.jobId} = ${workflowJobs.id} order by ${latestExecution.id} desc limit 1)`;
/** SQL filters use the same outcome and scheduling vocabulary as the response. */
const deliveryStatusSql = sql<string>`case ${workflowJobExecutions.status} when 'succeeded' then 'success' when 'canceled' then 'cancelled' else ${workflowJobExecutions.status}::text end`;
const deliveryJobStatusSql = sql<string>`case
  when ${workflowJobs.status} = 'pending' and ${workflowJobs.attempts} > 0 then 'retrying'
  when ${workflowJobs.status} = 'succeeded' and ${latestExecutionStatus} = 'skipped' then 'skipped'
  when ${workflowJobs.status} = 'succeeded' then 'success'
  when ${workflowJobs.status} = 'canceled' then 'cancelled'
  else ${workflowJobs.status}::text end`;

const DELIVERY_SELECTION = {
  execution: workflowJobExecutions,
  job: workflowJobs,
  subscriptionName: workflowEventSubscriptions.name,
  subscriptionEnabled: workflowEventSubscriptions.enabled,
  latestExecutionId,
  latestExecutionStatus,
} as const;

/** 投递记录查询：执行记录 ⋈ 父作业，并按 payload.subscriptionId 关联订阅名 */
function deliveriesQuery() {
  return jobExecutionsWithJob(DELIVERY_SELECTION).leftJoin(
    workflowEventSubscriptions,
    sql`(${workflowJobs.payload}->>'subscriptionId')::int = ${workflowEventSubscriptions.id}`,
  );
}

/** 投递记录范围条件：webhook_delivery 类型 + 当前用户租户范围（按父作业表判定） */
function deliveryConditions(...extra: (SQL | undefined)[]): SQL | undefined {
  return buildWhere(
    eq(workflowJobExecutions.jobType, 'webhook_delivery'),
    tenantCondition(workflowJobs, currentUser()),
    ...extra,
  );
}

export async function listDeliveries(q: QueryOutputOf<typeof workflowEventSubscriptionContract.deliveries>) {
  const { page, pageSize } = q;
  const where = deliveryConditions(
    q.subscriptionId ? sql`(${workflowJobs.payload}->>'subscriptionId')::int = ${q.subscriptionId}` : undefined,
    q.instanceId ? eq(workflowJobs.instanceId, q.instanceId) : undefined,
    q.status ? sql`${deliveryStatusSql} = ${q.status}` : undefined,
    q.jobStatus ? sql`${deliveryJobStatusSql} = ${q.jobStatus}` : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => countJobExecutions(where),
    rows: () =>
      withPagination(deliveriesQuery().where(where).orderBy(desc(workflowJobExecutions.id)).$dynamic(), page, pageSize),
    map: (r) => mapDelivery(r, r.subscriptionName),
  });
}

export async function getDelivery(id: number) {
  const [row] = await deliveriesQuery()
    .where(deliveryConditions(eq(workflowJobExecutions.id, id)))
    .limit(1);
  return mapDelivery(requireRow(row, '投递记录不存在'));
}

export async function getDeliveryBeforeAudit(id: number) {
  return getDelivery(id).catch((err) => {
    if (err instanceof HTTPException && err.status === 404) return null;
    throw err;
  });
}

export async function getDeliveriesBeforeAudit(ids: number[]) {
  if (!ids.length) return [];
  const rows = await deliveriesQuery()
    .where(deliveryConditions(inArray(workflowJobExecutions.id, ids)))
    .orderBy(desc(workflowJobExecutions.id));
  return rows.map((r) => mapDelivery(r, r.subscriptionName));
}

/** Only the latest execution of an enabled subscription can retry a terminal job. */
export async function retryDelivery(id: number) {
  const row = await getDelivery(id);
  if (!row.canRetry)
    throw new HTTPException(409, {
      message: '仅启用订阅的最新失败、死信或取消作业可以重试；等待自动重试的作业无需手动重试',
    });
  if (!(await retryJob(row.jobId))) throw new HTTPException(409, { message: '作业状态已改变，请刷新投递记录' });
  return getDelivery(id);
}

/** 批量重试（按 ids） */
export async function retryDeliveries(ids: number[]) {
  if (ids.length === 0) return 0;
  const rows = await getDeliveriesBeforeAudit(ids);
  if (rows.length === 0) return 0;
  let retried = 0;
  for (const jobId of new Set(rows.filter((row) => row.canRetry).map((row) => row.jobId)))
    if (await retryJob(jobId)) retried++;
  return retried;
}

async function enqueueDeliveryReplay(job: typeof workflowJobs.$inferSelect) {
  return enqueueJob({
    jobType: job.jobType,
    payload: (job.payload ?? {}) as Record<string, unknown>,
    instanceId: job.instanceId,
    taskId: job.taskId,
    nodeKey: job.nodeKey,
    idempotencyKey: `replay:${job.id}:${randomUUID()}`,
    correlationId: job.correlationId,
    priority: job.priority,
    maxAttempts: job.maxAttempts,
    executionTimeoutMs: job.executionTimeoutMs,
    tenantId: job.tenantId,
  });
}

export async function replayDelivery(id: number): Promise<{ count: number }> {
  const delivery = await getDelivery(id);
  if (!delivery.canReplay) throw new HTTPException(409, { message: '仅启用订阅的最新终态作业可以重新投递' });
  if (delivery.canRetry) {
    if (!(await retryJob(delivery.jobId))) throw new HTTPException(409, { message: '作业状态已改变，请刷新投递记录' });
  } else {
    const [job] = await db
      .select()
      .from(workflowJobs)
      .where(
        buildWhere(
          eq(workflowJobs.id, delivery.jobId),
          eq(workflowJobs.status, 'succeeded'),
          tenantCondition(workflowJobs, currentUser()),
        ),
      )
      .limit(1);
    if (!job) throw new HTTPException(409, { message: '作业状态已改变，请刷新投递记录' });
    await enqueueDeliveryReplay(job);
  }
  return { count: 1 };
}

/** 按筛选批量重放投递的最大条数（防止误操作一次重投海量历史投递） */
const DELIVERY_REPLAY_CAP = 500;

export interface ReplayDeliveriesFilter {
  subscriptionId?: number;
  eventType?: string;
  /** success=补发已成功；failed=重投失败/死信；pending=补投待执行；all/不传=全部状态 */
  status?: 'success' | 'failed' | 'pending' | 'all';
  /** 起止时间（按作业创建时间，YYYY-MM-DD HH:mm:ss） */
  startAt?: string;
  endAt?: string;
}

/**
 * 按筛选条件批量重放事件投递：把匹配的 webhook_delivery 作业重置为 pending 立即重投。
 * 与「按 ids 重试」互补——支持订阅 + 事件类型 + 时间范围 + 状态维度，含**补发已成功**投递。
 * 上限 DELIVERY_REPLAY_CAP，返回实际重放条数。
 */
export async function replayDeliveriesByFilter(f: ReplayDeliveriesFilter): Promise<{ count: number }> {
  const statusCondition = (): SQL | undefined => {
    switch (f.status) {
      case 'success':
        return and(eq(workflowJobs.status, 'succeeded'), sql`${latestExecutionStatus} = 'succeeded'`);
      case 'failed':
        return inArray(workflowJobs.status, ['failed', 'dead']);
      case 'pending':
        return eq(workflowJobs.status, 'pending');
      default:
        return undefined;
    }
  };
  const targets = await db
    .select()
    .from(workflowJobs)
    .where(
      buildWhere(
        eq(workflowJobs.jobType, 'webhook_delivery'),
        tenantCondition(workflowJobs, currentUser()),
        sql`exists (select 1 from ${workflowEventSubscriptions} where ${workflowEventSubscriptions.id} = (${workflowJobs.payload}->>'subscriptionId')::int and ${workflowEventSubscriptions.enabled} = true)`,
        f.subscriptionId ? sql`(${workflowJobs.payload}->>'subscriptionId')::int = ${f.subscriptionId}` : undefined,
        f.eventType ? sql`${workflowJobs.payload}->'event'->>'type' = ${f.eventType}` : undefined,
        statusCondition(),
        ...dateRangeConditions(workflowJobs.createdAt, f.startAt, f.endAt),
      ),
    )
    .orderBy(desc(workflowJobs.id))
    .limit(DELIVERY_REPLAY_CAP);
  if (targets.length === 0) return { count: 0 };
  let count = 0;
  for (const job of targets) {
    if (job.status === 'pending') {
      scheduleJobPickup(job.id, job.runAt);
      count++;
    } else if (job.status === 'failed' || job.status === 'dead' || job.status === 'canceled') {
      if (await retryJob(job.id)) count++;
    } else if (job.status === 'succeeded') {
      const replay = await enqueueDeliveryReplay(job);
      if (replay) count++;
    }
  }
  return { count };
}

// ─── 测试投递 ────────────────────────────────────────────────────────

export interface TestDeliveryResult {
  ok: boolean;
  httpStatus: number | null;
  durationMs: number;
  responseSnippet: string | null;
  error: string | null;
  requestUrl: string;
  eventType: string;
}

/**
 * 测试投递：向订阅地址同步发送一条带 test 标记的样例事件，立即返回 HTTP 结果。
 * - 复用真实投递的签名 / 自定义头 / 连接器链路，验证的就是线上路径；
 * - 不入作业队列、不产生投递记录，禁用中的订阅也可测试（便于上线前验证）。
 */
export async function testSubscriptionDelivery(id: number): Promise<TestDeliveryResult> {
  const row = await ensureSubscriptionExists(id);
  const eventType = (
    Array.isArray(row.events) && row.events.length > 0 ? row.events[0] : 'instance.approved'
  ) as string;
  const now = new Date();
  const sampleEvent = {
    eventId: randomUUID(),
    type: eventType,
    occurredAt: formatDateTime(now),
    instanceId: 0,
    definitionId: row.definitionId ?? 0,
    tenantId: null,
    test: true,
    note: '这是一条测试投递（非真实业务事件），用于验证订阅地址、签名与连接器配置',
  };
  const bodyStr = JSON.stringify(sampleEvent);
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Zenith-Event': eventType,
    'X-Zenith-Event-Id': sampleEvent.eventId,
    'X-Zenith-Test': '1',
    ...(parseHeaders(row.headers) ?? {}),
  };
  const startedAt = Date.now();
  const base: Omit<TestDeliveryResult, 'ok' | 'httpStatus' | 'responseSnippet' | 'error'> = {
    durationMs: 0,
    requestUrl: row.url,
    eventType,
  };
  try {
    if (row.signMode === 'hmacSha256') {
      headers['X-Zenith-Signature'] =
        `t=${timestamp},v1=${signHmac(requireSubscriptionSigningSecret(row.secretEncrypted), timestamp, bodyStr)}`;
    }
    if (row.connectorId) {
      const connector = await getConnectorRowById(row.connectorId);
      if (!connector) {
        return {
          ...base,
          durationMs: Date.now() - startedAt,
          ok: false,
          httpStatus: null,
          responseSnippet: null,
          error: `投递连接器 #${row.connectorId} 不存在`,
        };
      }
      if (!isWorkflowSubscriptionConnector(connector.type)) {
        return {
          ...base,
          durationMs: Date.now() - startedAt,
          ok: false,
          httpStatus: null,
          responseSnippet: null,
          error: '事件订阅仅支持 HTTP 或 Webhook 连接器',
        };
      }
      base.requestUrl = `[connector:${connector.code}] ${row.url ?? ''}`.trim();
      const r = await invokeConnector(connector, {
        path: row.url || undefined,
        method: 'POST',
        headers,
        body: bodyStr,
        source: 'webhook',
      });
      return {
        ...base,
        durationMs: Date.now() - startedAt,
        ok: r.ok,
        httpStatus: r.status ?? null,
        responseSnippet: r.responseSnippet ?? null,
        error: r.ok ? null : (r.error ?? '连接器调用失败'),
      };
    }
    const resp = await workflowHttpPost(row.url, bodyStr, { headers, timeout: 10_000 });
    const respText = await resp.text().catch(() => '');
    return {
      ...base,
      durationMs: Date.now() - startedAt,
      ok: resp.ok,
      httpStatus: resp.status,
      responseSnippet: respText.slice(0, 1024) || null,
      error: resp.ok ? null : `HTTP ${resp.status}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      durationMs: Date.now() - startedAt,
      ok: false,
      httpStatus: null,
      responseSnippet: null,
      error: msg.slice(0, 512),
    };
  }
}
