import { and, eq, gt, inArray, isNull, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';
import {
  ASYNC_TASK_ACTIVE_STATUSES as UNFINISHED_STATUSES,
  ASYNC_TASK_TERMINAL_STATUSES as TERMINAL_STATUSES,
} from '@zenith/shared/tasks';
import { requireRow } from '../db-assert';
import { db, withoutDbExecutor } from '../../db';
import { withDbScope, withSystemDbScope } from '../../db/scope';
import { asyncTaskItems, asyncTaskSubjects, asyncTasks, asyncTaskTypeConfigs, users } from '../../db/schema';
import type { AsyncTaskRow } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import {
  ensureLocalNodeQueue,
  getSystemJobState,
  isQueueNotFoundError,
  registerLocalNodeQueueWorker,
  isSchedulerNodeAlive,
  nodeQueueName,
  sendSystemJob,
  sendSystemJobAfter,
} from '../pg-boss-scheduler';
import { asyncTaskDispatchOptions, dispatchNeedsReplacement } from './dispatch-policy';
import { PROCESS_ID } from '../process-identity';
import { captureException } from '../error-tracking/reporter';
import {
  currentUser,
  runWithCurrentUser,
  currentCorrelationId,
  runWithCorrelationId,
  currentParentRef,
  runWithParentRef,
} from '../context';
import { exactTenantCondition, getCreateTenantId } from '../tenant';
import { buildWhere, nullableEq } from '../where-helpers';
import type { JwtPayload } from '../../middleware/auth';
import logger from '../logger';
import {
  ASYNC_TASK_QUEUE,
  ASYNC_TASK_RETENTION_DAYS,
  asyncTaskQueueName,
  HEARTBEAT_STALE_MS,
  PENDING_REDISPATCH_MS,
  resolveTaskLane,
  RETRY_BACKOFF_MAX_MS,
  TaskCancelledError,
  TaskNonRetryableError,
  TaskTimeoutError,
  type SubmitAsyncTaskInput,
  type TaskItemReport,
  type TaskProgressResult,
  type TaskProgressUpdate,
  type TaskRunContext,
} from './types';
export type { SubmitAsyncTaskInput } from './types';
import { getTaskHandler } from './registry';
import { getTaskTypePolicy } from './config';
import { pushTaskProgress } from './map';
import { normalizeAuditSubjects } from '../audit-subject';
import { isCanonicalEntityType } from '@zenith/shared/platform';
import { recordDomainEventViaPort as recordDomainEvent } from '../ports/domain-event-port';
import { completeAsyncTasks } from './terminal-events';
import { taskTransaction, runWithTaskExecution, TaskExecutionLostError } from './execution';
import { cleanupTaskState, resetTaskState, settleTaskState, transitionAsyncTasks } from './settlement';
import { rememberTransactionEffect } from '../transaction-effects';
import { currentPersistedOtelContext, runWithPersistedOtelContext, withAsyncSpan } from '../telemetry-context';

const TASK_HEARTBEAT_INTERVAL_MS = Math.floor(HEARTBEAT_STALE_MS / 3);

/** Keep a running lease alive while async handler work is in flight, even between progress reports. */
function startAsyncTaskHeartbeat(taskId: number, dispatchToken: string, deadline: Date): () => void {
  let inFlight = false;
  const timer = setInterval(() => {
    if (inFlight) return;
    inFlight = true;
    const heartbeat = withoutDbExecutor(() =>
      db
        .update(asyncTasks)
        .set({ heartbeatAt: new Date() })
        .where(
          and(
            eq(asyncTasks.id, taskId),
            eq(asyncTasks.status, 'running'),
            eq(asyncTasks.dispatchToken, dispatchToken),
            eq(asyncTasks.cancelRequested, false),
            gt(asyncTasks.heartbeatAt, sql`clock_timestamp() - ${HEARTBEAT_STALE_MS} * interval '1 millisecond'`),
            sql`clock_timestamp() < ${deadline.toISOString()}::timestamptz`,
          ),
        )
        .returning({ id: asyncTasks.id }),
    );
    void heartbeat
      .then(([row]) => {
        if (!row) clearInterval(timer);
      })
      .catch((err) => {
        logger.warn('[task-center] 任务执行心跳更新失败', { taskId, err });
      })
      .finally(() => {
        inFlight = false;
      });
  }, TASK_HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** 完整提交：业务记录提交后才投递，投递失败由 pending 扫描补投。 */
export async function submitAsyncTask(input: SubmitAsyncTaskInput): Promise<AsyncTaskRow> {
  const row = await db.transaction((tx) => persistAsyncTask(tx, input));
  await enqueueCommittedTask(row);
  return row;
}

/** Transactional submit result for callers that must atomically attach domain references. */
export async function persistAsyncTaskWithResult(
  executor: DbTransaction,
  input: SubmitAsyncTaskInput,
): Promise<{ row: AsyncTaskRow; created: boolean }> {
  const user = currentUser();
  if (input.subjectRefs?.length && input.tenantId === undefined)
    throw new Error('Task subjects require their business tenant');
  return persistTaskForPrincipalWithResult(executor, input, {
    userId: user.userId,
    tenantId: input.tenantId !== undefined ? input.tenantId : getCreateTenantId(user),
  });
}

/** 事务内入口：全部读取和写入共用 tx，调用方提交后再投递。 */
export async function persistAsyncTask(executor: DbTransaction, input: SubmitAsyncTaskInput): Promise<AsyncTaskRow> {
  return (await persistAsyncTaskWithResult(executor, input)).row;
}

/** Periodic business scanners submit jobs with an explicit tenant and system actor. */
export async function persistSystemAsyncTask(
  executor: DbTransaction,
  input: SubmitAsyncTaskInput,
  tenantId: number | null,
): Promise<AsyncTaskRow> {
  return (await persistTaskForPrincipalWithResult(executor, input, { userId: null, tenantId })).row;
}

async function persistTaskForPrincipalWithResult(
  executor: DbTransaction,
  input: SubmitAsyncTaskInput,
  principal: { userId: number | null; tenantId: number | null },
): Promise<{ row: AsyncTaskRow; created: boolean }> {
  const subjects = normalizeAuditSubjects(input.subjectRefs ?? []);
  if (subjects.some((subject) => !isCanonicalEntityType(subject.type)))
    throw new Error('Task has an unregistered subject type');
  const handler = getTaskHandler(input.taskType);
  if (!handler) throw new HTTPException(400, { message: `任务类型 "${input.taskType}" 未注册` });
  const { userId, tenantId } = principal;
  const idempotencyKey = input.idempotencyKey?.slice(0, 128) || null;
  await lockTaskAdmission(executor, input.taskType, userId, tenantId);
  const scope = and(
    eq(asyncTasks.taskType, input.taskType),
    nullableEq(asyncTasks.createdBy, userId),
    exactTenantCondition(asyncTasks.tenantId, tenantId),
  );
  if (idempotencyKey) {
    const [existing] = await executor
      .select()
      .from(asyncTasks)
      .where(and(scope, eq(asyncTasks.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (existing) {
      rememberTransactionEffect(executor, `task-pickup:${existing.id}`, () => enqueueCommittedTask(existing));
      return { row: existing, created: false };
    }
  }
  const policy = await getTaskTypePolicy(executor, input.taskType);
  if (!policy.enabled) {
    throw new HTTPException(400, { message: `「${handler.title}」已暂停提交，请联系管理员` });
  }
  if (!policy.allowConcurrent) {
    const unfinished = await executor.$count(asyncTasks, and(scope, inArray(asyncTasks.status, UNFINISHED_STATUSES)));
    if (unfinished > 0) {
      throw new HTTPException(400, { message: `已有进行中的「${handler.title}」任务，请等待其结束后再提交` });
    }
  }
  const values = {
    taskType: input.taskType,
    title: input.title?.slice(0, 128) || handler.title,
    payload: input.payload ?? {},
    maxAttempts: policy.maxAttempts,
    retryDelayMs: policy.retryDelayMs,
    idempotencyKey,
    tenantId,
    nextRunAt: input.nextRunAt ?? null,
    // 链路关联：任务与其提交请求同链，worker 执行时恢复该 trace 作用域
    correlationId: currentCorrelationId() ?? null,
    parentRef: currentParentRef() ?? null,
    ...currentPersistedOtelContext(),
    // 显式写入而非依赖 db Proxy 的审计注入：createdBy 是幂等作用域的一部分，
    // 下面的冲突回查要按它过滤，作用域不能取决于别处的副作用。
    createdBy: userId,
    // 节点亲和任务只能由本进程执行（操作本机资源），投递到本进程独有的队列
    nodeId: handler.affinity === 'node' ? PROCESS_ID : null,
    // 车道快照：此后按此车道投递/重投（handler 注册变更不影响在途任务）
    queueLane: handler.lane ?? 'interactive',
  };
  let row: AsyncTaskRow | undefined;
  if (idempotencyKey) {
    // 唯一性由 async_tasks_idem_{tenant,platform}_uq 两个部分索引保证（按租户是否为空二选一），
    // 故这里用不带 target 的 onConflictDoNothing，命中哪个索引都能兜住。
    [row] = await executor.insert(asyncTasks).values(values).onConflictDoNothing().returning();
    if (!row) {
      // 幂等命中：必须按完整作用域回查。只按 key 查会把别的租户/用户/任务类型的行
      // 连同 payload、result 一起返回给调用方。
      const [existing] = await executor
        .select()
        .from(asyncTasks)
        .where(
          and(
            eq(asyncTasks.idempotencyKey, idempotencyKey),
            eq(asyncTasks.taskType, input.taskType),
            nullableEq(asyncTasks.createdBy, userId),
            exactTenantCondition(asyncTasks.tenantId, tenantId),
          ),
        )
        .limit(1);
      if (existing) {
        rememberTransactionEffect(executor, `task-pickup:${existing.id}`, () => enqueueCommittedTask(existing));
        return { row: existing, created: false };
      }
      throw new HTTPException(500, { message: '任务提交异常，请重试' });
    }
  } else {
    [row] = await executor.insert(asyncTasks).values(values).returning();
  }
  if (subjects.length > 0) {
    await executor.insert(asyncTaskSubjects).values(
      subjects.map((subject) => ({
        taskId: row.id,
        tenantId,
        entityType: subject.type,
        entityKey: subject.key,
        role: subject.role,
      })),
    );
    await recordDomainEvent(executor, {
      eventType: 'tasks.async-task.created',
      payload: { taskType: input.taskType },
      subjects,
      tenantId,
      source: { type: 'tasks.async', key: String(row.id) },
      correlationId: currentCorrelationId(),
      parentRef: currentParentRef(),
      dedupeKey: `async-task:${row.id}:created`,
    });
  }
  rememberTransactionEffect(executor, `task-pickup:${row.id}`, () => enqueueCommittedTask(row));
  return { row, created: true };
}

/** 同一提交作用域串行准入，保护 allowConcurrent 的 count + insert。 */
async function lockTaskAdmission(
  executor: DbTransaction,
  taskType: string,
  userId: number | null,
  tenantId: number | null,
): Promise<void> {
  const key = JSON.stringify(['async-task-admission', tenantId, userId, taskType]);
  await executor.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function enqueueCommittedTask(row: AsyncTaskRow): Promise<void> {
  if (row.status !== 'pending') return;
  await enqueueTaskRow(row).catch((err) => {
    logger.error('[task-center] 已持久化任务投递失败，等待 pending 扫描补投', { taskId: row.id, err });
  });
  pushTaskProgress(row, { force: true });
}

/** 任务所属队列：节点亲和任务走目标进程独有的节点队列，其余按提交快照车道走分车道共享队列 */
function queueForTask(task: Pick<AsyncTaskRow, 'nodeId' | 'queueLane'>): string {
  return task.nodeId
    ? nodeQueueName(ASYNC_TASK_QUEUE, task.nodeId)
    : asyncTaskQueueName(resolveTaskLane(task.queueLane));
}

async function enqueueTaskRow(task: Pick<AsyncTaskRow, 'id' | 'nodeId'>): Promise<void> {
  return withAsyncSpan(
    'zenith.async_task.enqueue',
    async () => {
      let [current] = await db.select().from(asyncTasks).where(eq(asyncTasks.id, task.id)).limit(1);
      if (!current || current.status !== 'pending') return;
      const queue = queueForTask(current);
      let state: string | null;
      try {
        state = await getSystemJobState(queue, current.dispatchToken);
      } catch (error) {
        if (!current.nodeId || !isQueueNotFoundError(error) || !(await ensureLocalNodeQueue(queue))) throw error;
        state = null;
      }
      if (dispatchNeedsReplacement(state)) {
        // A broker timeout or disabled worker may terminate the message before the
        // business row is claimed. CAS rotates only that still-pending round.
        const [replacement] = await db
          .update(asyncTasks)
          .set({ dispatchToken: randomUUID() })
          .where(
            and(
              eq(asyncTasks.id, current.id),
              eq(asyncTasks.status, 'pending'),
              eq(asyncTasks.dispatchToken, current.dispatchToken),
            ),
          )
          .returning();
        if (!replacement) return;
        current = replacement;
      } else if (state) return; // One queued/active message already owns this round.
      const options = asyncTaskDispatchOptions(current);
      const payload = { taskId: current.id, dispatchToken: current.dispatchToken };
      const nextRunAt = current.nextRunAt;
      const send = () =>
        nextRunAt ? sendSystemJobAfter(queue, payload, nextRunAt, options) : sendSystemJob(queue, payload, options);
      try {
        await send();
      } catch (err) {
        // 本进程的节点队列可能被别的 worker 当作下线节点误删：重建后重试一次
        if (!task.nodeId || !isQueueNotFoundError(err) || !(await ensureLocalNodeQueue(queue))) throw err;
        await send();
      }
    },
    {
      'zenith.async.kind': 'async_task_enqueue',
      'zenith.async.task_id': task.id,
      'zenith.async.node_affine': Boolean(task.nodeId),
    },
  );
}

export async function enqueueAsyncTask(taskId: number): Promise<void> {
  const [row] = await db
    .select({ id: asyncTasks.id, nodeId: asyncTasks.nodeId })
    .from(asyncTasks)
    .where(eq(asyncTasks.id, taskId))
    .limit(1);
  if (!row) return;
  await enqueueTaskRow(row);
}

/** 从任务行还原创建者身份（handler 内可用 currentUser()、审计上下文） */
async function getCreatorPayload(row: AsyncTaskRow): Promise<JwtPayload | null> {
  if (!row.createdBy) return null;
  const user = await db.query.users.findFirst({
    where: eq(users.id, row.createdBy),
    columns: { id: true, username: true, tenantId: true },
    with: { userRoles: { columns: {}, with: { role: { columns: { code: true } } } } },
  });
  if (!user) return null;
  return {
    userId: user.id,
    username: user.username,
    roles: user.userRoles.map((item) => item.role.code),
    tenantId: user.tenantId,
  };
}

async function applyProgress(
  taskId: number,
  dispatchToken: string,
  deadline: Date,
  update: TaskProgressUpdate,
): Promise<TaskProgressResult> {
  const set: Partial<typeof asyncTasks.$inferInsert> = { heartbeatAt: new Date() };
  if (update.processed !== undefined) set.processedCount = Math.max(0, Math.trunc(update.processed));
  if (update.failed !== undefined) set.failedCount = Math.max(0, Math.trunc(update.failed));
  if (update.total !== undefined) set.totalCount = update.total === null ? null : Math.max(0, Math.trunc(update.total));
  if (update.note !== undefined) set.progressNote = update.note?.slice(0, 256) ?? null;
  if (update.checkpoint !== undefined) set.checkpoint = update.checkpoint;
  // 进度上报只需回传事件/取消判断所需的小列，避免频繁 RETURNING 整行大 JSONB（payload/checkpoint/result）。
  const [row] = await db
    .update(asyncTasks)
    .set(set)
    .where(
      and(
        eq(asyncTasks.id, taskId),
        eq(asyncTasks.status, 'running'),
        eq(asyncTasks.dispatchToken, dispatchToken),
        eq(asyncTasks.cancelRequested, false),
        gt(asyncTasks.heartbeatAt, sql`clock_timestamp() - ${HEARTBEAT_STALE_MS} * interval '1 millisecond'`),
        sql`clock_timestamp() < ${deadline.toISOString()}::timestamptz`,
      ),
    )
    .returning({
      id: asyncTasks.id,
      createdBy: asyncTasks.createdBy,
      status: asyncTasks.status,
      cancelRequested: asyncTasks.cancelRequested,
    });
  // 行已不是 running（被取消/被兜底回收）→ 通知 handler 尽快退出
  if (!row) return { cancelRequested: true };
  pushTaskProgress(row);
  return { cancelRequested: row.cancelRequested };
}

/** 批量 upsert 任务项明细（按 taskId+itemKey 幂等，重试覆盖旧状态）；deadline 后拒绝迟到写入（与 applyProgress 同 fencing 口径） */
async function applyItemReports(
  taskId: number,
  dispatchToken: string,
  attempt: number,
  deadline: Date,
  items: TaskItemReport[],
): Promise<void> {
  if (items.length === 0) return;
  const values = items.map((item) => ({
    taskId,
    itemKey: item.key.slice(0, 128),
    label: item.label?.slice(0, 256) ?? null,
    status: item.status,
    message: item.message?.slice(0, 2000) ?? null,
    data: item.data ?? null,
    attempt,
  }));
  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: asyncTasks.id })
      .from(asyncTasks)
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.status, 'running'),
          eq(asyncTasks.dispatchToken, dispatchToken),
          sql`clock_timestamp() < ${deadline.toISOString()}::timestamptz`,
        ),
      )
      .for('update')
      .limit(1);
    if (!owner) return;
    await tx
      .insert(asyncTaskItems)
      .values(values)
      .onConflictDoUpdate({
        target: [asyncTaskItems.taskId, asyncTaskItems.itemKey],
        set: {
          label: sql`excluded.label`,
          status: sql`excluded.status`,
          message: sql`excluded.message`,
          data: sql`excluded.data`,
          attempt: sql`excluded.attempt`,
          updatedAt: new Date(),
        },
      });
  });
}

/** 计算第 attempts 次失败后的重试延迟：base * 2^(attempts-1)，上限 15 分钟 */
function retryDelayFor(attempts: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** Math.max(attempts - 1, 0), RETRY_BACKOFF_MAX_MS);
}

/** 执行一个任务（由队列 Worker 调用）；返回写入调度中心运行日志的消息 */
export async function runAsyncTask(taskId: number, dispatchToken?: string): Promise<string> {
  return withSystemDbScope(`async-task:${taskId}`, () => runAsyncTaskWithScope(taskId, dispatchToken));
}

async function runAsyncTaskWithScope(taskId: number, dispatchToken?: string): Promise<string> {
  // 原子领取：仅 pending 且到达 nextRunAt（重试退避）可被领取，重复投递/并发消费天然无害
  const now = new Date();
  const [claimed] = await withAsyncSpan(
    'zenith.async_task.claim',
    () =>
      transitionAsyncTasks(
        {
          status: 'running',
          attempts: sql`${asyncTasks.attempts} + 1`,
          startedAt: sql`coalesce(${asyncTasks.startedAt}, now())`,
          heartbeatAt: now,
          nextRunAt: null,
          errorMessage: null,
        },
        buildWhere(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.status, 'pending'),
          dispatchToken ? eq(asyncTasks.dispatchToken, dispatchToken) : undefined,
          or(isNull(asyncTasks.nextRunAt), lte(asyncTasks.nextRunAt, now)),
        )!,
      ),
    {
      'zenith.async.kind': 'async_task_claim',
      'zenith.async.task_id': taskId,
      'zenith.async.dispatch_token_present': Boolean(dispatchToken),
    },
  );
  if (!claimed) return `任务 #${taskId} 无需执行（已被领取、已结束或未到重试时间）`;
  const ownedRun = and(
    eq(asyncTasks.id, taskId),
    eq(asyncTasks.status, 'running'),
    eq(asyncTasks.dispatchToken, claimed.dispatchToken),
  );
  pushTaskProgress(claimed, { force: true });

  const handler = getTaskHandler(claimed.taskType);
  if (!handler) {
    const [failedRow] = await completeAsyncTasks(
      { status: 'failed', errorMessage: `任务类型 "${claimed.taskType}" 未注册`, completedAt: new Date() },
      ownedRun,
    );
    if (failedRow) pushTaskProgress(failedRow, { force: true });
    return `任务 #${taskId} 失败：任务类型 "${claimed.taskType}" 未注册`;
  }

  // clamp 到 setTimeout 可表示上限（2^31-1ms ≈ 24.8 天），避免溢出成 1ms 误杀
  const executionTimeoutMs = Math.min(handler.executionTimeoutMs ?? 600_000, 2_147_483_647);
  const execution = {
    taskId: claimed.id,
    dispatchToken: claimed.dispatchToken,
    deadline: new Date(Date.now() + executionTimeoutMs),
  };
  const timeoutError = () => new TaskTimeoutError(`任务执行超过时限（${executionTimeoutMs}ms）`);
  // 硬超时：到期 abort 信号并由竞速终态化（忽略 signal 的 handler 也不会无限占住执行槽）
  const timeoutController = new AbortController();
  const timeoutTimer = setTimeout(
    () => {
      timeoutController.abort(timeoutError());
    },
    Math.max(0, execution.deadline.getTime() - Date.now()),
  );
  timeoutTimer.unref?.();
  const ctx: TaskRunContext = {
    transaction: (fn) => runWithTaskExecution(execution, () => taskTransaction(fn)),
    signal: timeoutController.signal,
    tenantId: claimed.tenantId,
    taskId: claimed.id,
    dispatchToken: claimed.dispatchToken,
    payload: claimed.payload ?? {},
    checkpoint: claimed.checkpoint ?? null,
    attempt: claimed.attempts, // 领取时已 +1，returning 返回的是自增后的值
    progress: (update) => applyProgress(claimed.id, claimed.dispatchToken, execution.deadline, update),
    reportItems: (items) =>
      applyItemReports(claimed.id, claimed.dispatchToken, claimed.attempts, execution.deadline, items),
    isCancelRequested: async () => {
      const [row] = await db
        .select({ cancelRequested: asyncTasks.cancelRequested, status: asyncTasks.status })
        .from(asyncTasks)
        .where(ownedRun)
        .limit(1);
      return !row || row.status !== 'running' || row.cancelRequested;
    },
  };

  const stopHeartbeat = startAsyncTaskHeartbeat(claimed.id, claimed.dispatchToken, execution.deadline);
  let creator: JwtPayload | null = null;
  try {
    creator = await getCreatorPayload(claimed);
    // 恢复提交时的链路作用域并登记因果父节点：handler 内的日志/作业/事件/通知继续同链且挂到本任务下
    const runHandler = () => {
      const taskScope =
        claimed.tenantId != null
          ? ({ mode: 'tenant', tenantId: claimed.tenantId, reason: 'async-task' } as const)
          : ({ mode: 'system', reason: 'async-task-platform' } as const);
      return withDbScope(taskScope, () =>
        runWithTaskExecution(execution, () =>
          runWithParentRef(`task:${claimed.id}`, () =>
            withAsyncSpan(
              'zenith.async_task.run',
              () => (creator ? runWithCurrentUser(creator, () => handler.run(ctx)) : handler.run(ctx)),
              {
                'zenith.async.kind': 'async_task',
                'zenith.async.task_type': claimed.taskType,
                'zenith.async.attempt': claimed.attempts,
              },
            ),
          ),
        ),
      );
    };
    const handlerPromise = runWithPersistedOtelContext(claimed, () =>
      claimed.correlationId ? runWithCorrelationId(claimed.correlationId, runHandler) : runHandler(),
    );
    // 超时竞速：handler 不理会 signal 时，到期仍以 TaskTimeoutError 终态化（迟到结果被丢弃）。
    // 同时记录 handler 的结束时间：事件循环被同步任务阻塞时 setTimeout 可能晚于截止时间才执行，
    // 此时竞速会先拿到 handler 结果，不能把它误判为成功。
    const handlerOutcome = handlerPromise.then(
      (value) => ({ ok: true as const, value, settledAt: Date.now() }),
      (error) => ({ ok: false as const, error, settledAt: Date.now() }),
    );
    const outcome = await Promise.race([
      handlerOutcome,
      new Promise<never>((_, reject) => {
        if (timeoutController.signal.aborted) reject(timeoutController.signal.reason);
        else
          timeoutController.signal.addEventListener('abort', () => reject(timeoutController.signal.reason), {
            once: true,
          });
      }),
    ]);
    if (outcome.settledAt >= execution.deadline.getTime()) throw timeoutError();
    if (!outcome.ok) throw outcome.error;
    const result = outcome.value;

    const [current] = await db.select().from(asyncTasks).where(eq(asyncTasks.id, taskId)).limit(1);
    if (!current || current.status !== 'running' || current.dispatchToken !== claimed.dispatchToken) {
      return `任务 #${taskId} 已被其他流程接管（当前状态：${current?.status ?? '不存在'}）`;
    }
    const finalStatus = current.cancelRequested ? 'cancelled' : 'success';
    const [finalRow] = await completeAsyncTasks(
      {
        status: finalStatus,
        ...(result && typeof result === 'object' ? { result } : {}),
        completedAt: new Date(),
      },
      ownedRun,
    );
    if (finalRow) pushTaskProgress(finalRow, { force: true });
    return finalStatus === 'cancelled'
      ? `任务 #${taskId}「${claimed.title}」已取消`
      : `任务 #${taskId}「${claimed.title}」执行成功`;
  } catch (caught) {
    let err = caught;
    if (err instanceof TaskExecutionLostError) {
      const [owner] = await db
        .select({ cancelRequested: asyncTasks.cancelRequested })
        .from(asyncTasks)
        .where(ownedRun)
        .limit(1);
      if (!owner?.cancelRequested) return `任务 #${taskId} 执行权失效，等待恢复扫描`;
      err = new TaskCancelledError(err.message);
    }
    const message = (err instanceof Error ? err.message : '任务执行失败').slice(0, 2000);
    if (err instanceof TaskCancelledError) {
      const [cancelledRow] = await completeAsyncTasks(
        {
          status: 'cancelled',
          errorMessage: message,
          ...(err.result ? { result: err.result } : {}),
          completedAt: new Date(),
          heartbeatAt: null,
        },
        ownedRun,
      );
      if (cancelledRow) pushTaskProgress(cancelledRow, { force: true });
      return `任务 #${taskId} 已取消：${message}`;
    }

    // 自动重试：未用尽 maxAttempts 且未请求取消 → 回到 pending，按退避延迟重投（保留 checkpoint 断点续跑）
    const [currentRow] = await db
      .select({ cancelRequested: asyncTasks.cancelRequested })
      .from(asyncTasks)
      .where(ownedRun)
      .limit(1);
    if (!currentRow) return `任务 #${taskId} 已由新执行轮次接管`;
    const canRetry =
      !(err instanceof TaskNonRetryableError) &&
      claimed.attempts < claimed.maxAttempts &&
      !(currentRow?.cancelRequested ?? false);
    // 每次尝试都进异常日志：可重试失败记 warning，终态失败记 error；catch 已在 handler 的链路 / 身份作用域之外，显式补上
    captureException(err, {
      kind: 'job_failure',
      job: {
        type: claimed.taskType,
        id: taskId,
        attempt: claimed.attempts,
        maxAttempts: claimed.maxAttempts,
        final: !canRetry,
      },
      correlationId: claimed.correlationId ?? null,
      userId: creator?.userId ?? claimed.createdBy ?? null,
      username: creator?.username ?? null,
      tenantId: creator?.tenantId ?? claimed.tenantId ?? null,
      extra: { title: claimed.title },
    });
    if (canRetry) {
      const delayMs = retryDelayFor(claimed.attempts, claimed.retryDelayMs);
      const nextRunAt = new Date(Date.now() + delayMs);
      const retryRow = await withAsyncSpan(
        'zenith.async_task.retry',
        async () => {
          const [row] = await transitionAsyncTasks(
            {
              status: 'pending',
              errorMessage: message,
              progressNote: `执行失败，${Math.round(delayMs / 1000)} 秒后自动重试（第 ${claimed.attempts + 1}/${claimed.maxAttempts} 次）`,
              nextRunAt,
              heartbeatAt: null,
              dispatchToken: randomUUID(),
            },
            ownedRun,
          );
          if (row) {
            pushTaskProgress(row, { force: true });
            await enqueueCommittedTask(row);
          }
          return row;
        },
        {
          'zenith.async.kind': 'async_task_retry',
          'zenith.async.task_id': taskId,
          'zenith.async.task_type': claimed.taskType,
          'zenith.async.attempt': claimed.attempts,
        },
      );
      if (retryRow) {
        logger.warn(
          `[task-center] 任务 #${taskId} 第 ${claimed.attempts} 次执行失败，${Math.round(delayMs / 1000)}s 后自动重试：${message}`,
        );
        return `任务 #${taskId} 执行失败，已安排第 ${claimed.attempts + 1}/${claimed.maxAttempts} 次自动重试`;
      }
    }

    const [failedRow] = await completeAsyncTasks(
      { status: 'failed', errorMessage: message, completedAt: new Date() },
      ownedRun,
    );
    if (failedRow) pushTaskProgress(failedRow, { force: true });
    throw err; // 让调度中心运行日志记为 failed（触发告警策略）
  } finally {
    clearTimeout(timeoutTimer);
    stopHeartbeat();
  }
}

/** 取消任务：pending 直接终止；running 置协作式取消标记，由 handler 在处理间隙退出 */
export async function requestCancelAsyncTask(taskId: number, scope?: SQL): Promise<AsyncTaskRow> {
  const [pendingRow] = await completeAsyncTasks(
    { status: 'cancelled', cancelRequested: true, completedAt: new Date() },
    buildWhere(eq(asyncTasks.id, taskId), eq(asyncTasks.status, 'pending'), scope),
  );
  if (pendingRow) {
    pushTaskProgress(pendingRow, { force: true });
    return pendingRow;
  }
  const [runningRow] = await transitionAsyncTasks(
    { cancelRequested: true },
    buildWhere(eq(asyncTasks.id, taskId), eq(asyncTasks.status, 'running'), scope),
  );
  if (runningRow) {
    pushTaskProgress(runningRow, { force: true });
    return runningRow;
  }
  throw new HTTPException(400, { message: '仅待执行或执行中的任务可以取消' });
}

/** 断点恢复：保留进度与 checkpoint，从中断处继续（failed / cancelled 可用） */
export async function resumeAsyncTask(taskId: number, scope?: SQL): Promise<AsyncTaskRow> {
  const [maybeRow] = await transitionAsyncTasks(
    {
      status: 'pending',
      dispatchToken: randomUUID(),
      cancelRequested: false,
      errorMessage: null,
      completedAt: null,
      heartbeatAt: null,
      nextRunAt: null,
    },
    buildWhere(eq(asyncTasks.id, taskId), inArray(asyncTasks.status, ['failed', 'cancelled']), scope),
  );
  const row = requireRow(maybeRow, '仅失败或已取消的任务可以断点恢复', 400);
  await enqueueCommittedTask(row);
  return row;
}

/** 重新开始：清空进度 / 断点 / 结果 / 明细，从头执行（任意已结束状态可用） */
export async function restartAsyncTask(taskId: number, scope?: SQL): Promise<AsyncTaskRow> {
  const row = await db.transaction((tx) => restartAsyncTaskInTransaction(tx, taskId, scope));
  await enqueueCommittedTask(row);
  return row;
}

export async function restartAsyncTaskInTransaction(
  executor: DbTransaction,
  taskId: number,
  scope?: SQL,
): Promise<AsyncTaskRow> {
  const [maybeExisting] = await executor
    .select()
    .from(asyncTasks)
    .where(buildWhere(eq(asyncTasks.id, taskId), scope))
    .limit(1);
  const existing = requireRow(maybeExisting, '任务不存在');
  await lockTaskAdmission(executor, existing.taskType, existing.createdBy, existing.tenantId);
  const policy = await getTaskTypePolicy(executor, existing.taskType);
  if (!policy.enabled) throw new HTTPException(400, { message: '该任务类型已暂停提交' });
  if (!policy.allowConcurrent) {
    const unfinished = await executor.$count(
      asyncTasks,
      and(
        eq(asyncTasks.taskType, existing.taskType),
        nullableEq(asyncTasks.createdBy, existing.createdBy),
        exactTenantCondition(asyncTasks.tenantId, existing.tenantId),
        inArray(asyncTasks.status, UNFINISHED_STATUSES),
      ),
    );
    if (unfinished > 0) throw new HTTPException(400, { message: '已有进行中的同类型任务，请等待其结束后再提交' });
  }
  const [maybeRow] = await executor
    .update(asyncTasks)
    .set({
      status: 'pending',
      dispatchToken: randomUUID(),
      processedCount: 0,
      failedCount: 0,
      progressNote: null,
      checkpoint: null,
      result: null,
      errorMessage: null,
      cancelRequested: false,
      attempts: 0,
      maxAttempts: policy.maxAttempts, // 重新开始时按当前策略重新快照
      retryDelayMs: policy.retryDelayMs,
      startedAt: null,
      completedAt: null,
      heartbeatAt: null,
      nextRunAt: null,
    })
    .where(buildWhere(eq(asyncTasks.id, taskId), inArray(asyncTasks.status, TERMINAL_STATUSES), scope))
    .returning();
  const row = requireRow(maybeRow, '仅已结束的任务可以重新开始', 400);
  await resetTaskState(executor, existing);
  await settleTaskState(executor, [row]);
  await executor.delete(asyncTaskItems).where(eq(asyncTaskItems.taskId, taskId));
  return row;
}

/**
 * 兜底扫描（每分钟）：
 * 1. 回收卡死的 running 任务（心跳超时，进程崩溃/重启导致）→ 从断点重投续跑；
 * 2. 重投长时间未被领取的 pending 任务（如队列消息丢失）。
 */
export async function drainAsyncTasks(): Promise<{ recovered: number; redispatched: number; orphaned: number }> {
  const staleCutoff = new Date(Date.now() - HEARTBEAT_STALE_MS);
  const staleRunning = and(
    eq(asyncTasks.status, 'running'),
    or(
      lt(asyncTasks.heartbeatAt, staleCutoff),
      and(isNull(asyncTasks.heartbeatAt), lt(asyncTasks.updatedAt, staleCutoff)),
    ),
  );

  // 卡死且已请求取消 → 直接终止
  const cancelledRows = await completeAsyncTasks(
    { status: 'cancelled', completedAt: new Date() },
    and(staleRunning, eq(asyncTasks.cancelRequested, true)),
  );
  for (const row of cancelledRows) pushTaskProgress(row, { force: true });

  // Recovery must not give a crashed privilege-changing handler an unlimited attempt budget.
  const exhaustedRows = await completeAsyncTasks(
    { status: 'failed', completedAt: new Date(), errorMessage: '任务执行心跳失效，已耗尽执行次数' },
    and(staleRunning, eq(asyncTasks.cancelRequested, false), sql`${asyncTasks.attempts} >= ${asyncTasks.maxAttempts}`),
  );
  for (const row of exhaustedRows) pushTaskProgress(row, { force: true });

  // 卡死未取消 → 回收为 pending 从断点续跑
  const recoveredRows = await transitionAsyncTasks(
    { status: 'pending', heartbeatAt: null, dispatchToken: sql`gen_random_uuid()` },
    and(staleRunning, eq(asyncTasks.cancelRequested, false), sql`${asyncTasks.attempts} < ${asyncTasks.maxAttempts}`),
  );

  // 长时间停留 pending 且已到执行时间 → 兜底重投（原子领取保证重复投递无害；退避中的重试任务不提前投）
  const pendingCutoff = new Date(Date.now() - PENDING_REDISPATCH_MS);
  const stalePending = await db
    .select({ id: asyncTasks.id, nodeId: asyncTasks.nodeId })
    .from(asyncTasks)
    .where(
      and(
        eq(asyncTasks.status, 'pending'),
        lt(asyncTasks.updatedAt, pendingCutoff),
        or(isNull(asyncTasks.nextRunAt), lte(asyncTasks.nextRunAt, new Date())),
      ),
    );

  // 逐条重投：单条失败（队列缺失、投递异常）只记日志，不中断本轮其余任务的补投
  let redispatched = 0;
  let orphaned = 0;
  const redispatch = async (row: Pick<AsyncTaskRow, 'id' | 'nodeId'>, reason: string) => {
    try {
      if (await failIfNodeGone(row)) {
        orphaned += 1;
        return;
      }
      await enqueueTaskRow(row);
      redispatched += 1;
      if (reason) logger.warn(`[task-center] ${reason} #${row.id}，已重投`);
    } catch (err) {
      logger.error(`[task-center] 任务 #${row.id} 兜底重投失败，等待下一轮`, err);
    }
  };
  for (const row of recoveredRows) await redispatch(row, '回收卡死任务');
  for (const row of stalePending) await redispatch(row, '');

  return { recovered: cancelledRows.length + recoveredRows.length, redispatched, orphaned };
}

/**
 * 节点亲和任务的目标进程已下线（无活跃心跳）时没有任何进程能执行它：标记失败并告知用户重新提交，
 * 而不是让它永远停在 pending 被反复重投。返回 true 表示已按孤儿处理。
 */
async function failIfNodeGone(task: Pick<AsyncTaskRow, 'id' | 'nodeId'>): Promise<boolean> {
  if (!task.nodeId || (await isSchedulerNodeAlive(task.nodeId))) return false;
  const [row] = await completeAsyncTasks(
    {
      status: 'failed',
      errorMessage: `执行节点 ${task.nodeId} 已下线，该任务只能在提交它的服务节点执行，请重新提交`,
      completedAt: new Date(),
    },
    and(eq(asyncTasks.id, task.id), eq(asyncTasks.status, 'pending')),
  );
  if (row) {
    pushTaskProgress(row, { force: true });
    logger.warn(`[task-center] 节点亲和任务 #${task.id} 的目标节点 ${task.nodeId} 已下线，已标记失败`);
  }
  return true;
}

/**
 * 保留期清理的口径：有类型级覆盖的任务类型各按自身保留期，其余类型走全局保留期。
 * 清理与「数据保留策略」预览计数共用这一组条件，二者不会漂移。
 */
async function cleanableTaskWheres(retentionDays: number): Promise<SQL[]> {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const expiredBefore = (days: number) => lt(asyncTasks.completedAt, new Date(now - days * dayMs));
  const overrides = await db
    .select({ taskType: asyncTaskTypeConfigs.taskType, retentionDays: asyncTaskTypeConfigs.retentionDays })
    .from(asyncTaskTypeConfigs)
    .where(gt(asyncTaskTypeConfigs.retentionDays, 0));
  const overridden = overrides.flatMap((o) =>
    o.retentionDays == null ? [] : [{ taskType: o.taskType, retentionDays: o.retentionDays }],
  );
  const perType = overridden.map((o) =>
    and(
      eq(asyncTasks.taskType, o.taskType),
      inArray(asyncTasks.status, TERMINAL_STATUSES),
      expiredBefore(o.retentionDays),
    ),
  );
  const overriddenTypes = overridden.map((o) => o.taskType);
  const rest = buildWhere(
    inArray(asyncTasks.status, TERMINAL_STATUSES),
    expiredBefore(retentionDays),
    overriddenTypes.length > 0 ? notInArray(asyncTasks.taskType, overriddenTypes) : undefined,
  );
  // 每组都至少含状态 + 截止时间两个条件，不可能退化为「无 WHERE」；此处只收窄类型
  return [...perType, rest].filter((where): where is SQL => where !== undefined);
}

const TASK_CLEANUP_BATCH_SIZE = 500;

/** 清理超过保留期的已结束任务记录（支持类型级保留期覆盖），按批短事务避免大表长锁与全量 RETURNING，返回清理数量 */
export async function cleanupAsyncTasks(retentionDays = ASYNC_TASK_RETENTION_DAYS): Promise<number> {
  let cleaned = 0;
  for (const where of await cleanableTaskWheres(retentionDays)) {
    for (;;) {
      const rows = await db.transaction(async (tx) => {
        // 每批最多删除固定行数并跳过已被其它实例锁定的行；返回行数交给类型 cleanup 钩子释放业务引用。
        const batchWhere = and(
          where,
          sql`${asyncTasks.id} IN (
          SELECT id FROM async_tasks WHERE ${where}
          ORDER BY id LIMIT ${TASK_CLEANUP_BATCH_SIZE} FOR UPDATE SKIP LOCKED
        )`,
        )!;
        const deleted = await tx.delete(asyncTasks).where(batchWhere).returning();
        await cleanupTaskState(tx, deleted);
        return deleted;
      });
      cleaned += rows.length;
      if (rows.length < TASK_CLEANUP_BATCH_SIZE) break;
    }
  }
  return cleaned;
}

/** 待清理的已结束任务数量（与 cleanupAsyncTasks 同口径，供数据保留策略预览） */
export async function countCleanableAsyncTasks(retentionDays = ASYNC_TASK_RETENTION_DAYS): Promise<number> {
  let pending = 0;
  for (const where of await cleanableTaskWheres(retentionDays)) pending += await db.$count(asyncTasks, where);
  return pending;
}

/** Each role can execute tasks bound to its own host resources. */
export async function startNodeTaskWorker(): Promise<void> {
  const { listTaskHandlers } = await import('./registry');
  const handlers = listTaskHandlers();
  if (handlers.some((handler) => handler.affinity === 'node')) {
    await registerLocalNodeQueueWorker<{ taskId: number; dispatchToken?: string }>(
      ASYNC_TASK_QUEUE,
      async ({ taskId, dispatchToken }) => {
        if (dispatchToken) await runAsyncTask(taskId, dispatchToken);
      },
      { retentionSeconds: 60 * 60 * 24 },
    );
  }
}

export interface SystemTaskKey {
  taskType: string;
  idempotencyKey: string;
  tenantId: number | null;
}
/** Always locks the task before callers lock domain rows. */
export async function lockSystemTask(executor: DbTransaction, key: SystemTaskKey): Promise<AsyncTaskRow> {
  const [row] = await executor
    .select()
    .from(asyncTasks)
    .where(
      and(
        eq(asyncTasks.taskType, key.taskType),
        eq(asyncTasks.idempotencyKey, key.idempotencyKey),
        isNull(asyncTasks.createdBy),
        exactTenantCondition(asyncTasks.tenantId, key.tenantId),
      ),
    )
    .for('update')
    .limit(1);
  return requireRow(row, '业务任务不存在');
}
export async function retrySystemTaskInTransaction(executor: DbTransaction, task: AsyncTaskRow): Promise<AsyncTaskRow> {
  if (task.createdBy !== null) throw new Error('Only a system-owned task can be retried through this API');
  const [row] = await executor
    .update(asyncTasks)
    .set({
      status: 'pending',
      attempts: 0,
      dispatchToken: randomUUID(),
      cancelRequested: false,
      errorMessage: null,
      completedAt: null,
      heartbeatAt: null,
      nextRunAt: null,
    })
    .where(
      and(
        eq(asyncTasks.id, task.id),
        eq(asyncTasks.dispatchToken, task.dispatchToken),
        inArray(asyncTasks.status, ['failed', 'cancelled']),
      ),
    )
    .returning();
  requireRow(row, '任务仍在自动重试或执行中，请稍后刷新', 409);
  await settleTaskState(executor, [row]);
  rememberTransactionEffect(executor, `task-pickup:${row.id}`, () => enqueueCommittedTask(row));
  return row;
}
