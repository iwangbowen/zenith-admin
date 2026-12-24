import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { and, asc, eq, gt, inArray, isNull, lte, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { WorkflowJobType } from '@zenith/shared/workflow';
import { db } from '../../db';
import { withDbScope } from '../../db/scope';
import {
  workflowJobs,
  workflowJobExecutions,
  workflowInstances,
  workflowTasks,
  type WorkflowJobRow,
  type NewWorkflowJob,
} from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { currentCorrelationId, currentParentRef, runWithCorrelationId, runWithParentRef } from '../context';
import { formatDateTime } from '../datetime';
import {
  WORKFLOW_JOB_LEASE_MS,
  WORKFLOW_JOB_HEARTBEAT_MS,
  WORKFLOW_JOB_EXECUTION_TIMEOUT_MS,
  type WorkflowJobContext,
  type WorkflowJobResult,
} from './types';
import {
  WorkflowJobSkip,
  WorkflowJobPermanentError,
  WorkflowJobError,
  WorkflowJobLeaseLostError,
  WorkflowJobDeadlineError,
} from './errors';
import { computeBackoffMs } from './backoff';
import { getJobHandler, runJobSettlement } from './registry';
import { isIndeterminateExternalStatus } from './external-effects';
import { currentWorkflowJobContext, ownedJobCondition, runWithWorkflowJobContext } from './lease';
import { flushWorkflowJobEffects } from './execution-context';
import { publishWorkflowJobPickup, rememberWorkflowJobPickup, scheduleJobPickup } from './publication';
import { currentPersistedOtelContext, runWithPersistedOtelContext, withAsyncSpan } from '../telemetry-context';
export { scheduleJobPickup, flushWorkflowJobPickups } from './publication';
export { WORKFLOW_ADVANCING_JOB_TYPES } from '@zenith/shared/workflow';

const WORKER_ID = `${hostname()}:${process.pid}`.slice(0, 64);
const clearedLease = { leaseToken: null, leaseUntil: null, executionDeadline: null, lockedAt: null, lockedBy: null };
const dbNow = sql`clock_timestamp()`;

export interface EnqueueJobInput {
  jobType: WorkflowJobType;
  payload?: Record<string, unknown>;
  instanceId?: number | null;
  taskId?: number | null;
  nodeKey?: string | null;
  idempotencyKey?: string | null;
  correlationId?: string | null;
  priority?: number;
  maxAttempts?: number;
  executionTimeoutMs?: number;
  runAt?: Date;
  tenantId?: number | null;
}

function jobValues(input: EnqueueJobInput): NewWorkflowJob {
  return {
    jobType: input.jobType,
    status: 'pending',
    payload: input.payload ?? {},
    instanceId: input.instanceId ?? null,
    taskId: input.taskId ?? null,
    nodeKey: input.nodeKey ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    correlationId: input.correlationId ?? currentCorrelationId() ?? null,
    parentRef: currentParentRef() ?? null,
    ...currentPersistedOtelContext(),
    priority: input.priority ?? 100,
    maxAttempts: input.maxAttempts ?? 1,
    runAt: input.runAt ?? new Date(),
    tenantId: input.tenantId ?? null,
    executionTimeoutMs: Math.max(1, Math.min(input.executionTimeoutMs ?? WORKFLOW_JOB_EXECUTION_TIMEOUT_MS, 3_600_000)),
  };
}

export async function enqueueWorkflowJobsInTx(executor: DbExecutor, input: readonly EnqueueJobInput[]): Promise<void> {
  for (let offset = 0; offset < input.length; offset += 256) {
    const [first] = await executor
      .insert(workflowJobs)
      .values(input.slice(offset, offset + 256).map(jobValues))
      .onConflictDoNothing({ target: workflowJobs.idempotencyKey })
      .returning({ id: workflowJobs.id, runAt: workflowJobs.runAt });
    if (first) rememberWorkflowJobPickup(executor, first.id, first.runAt);
  }
}

/** Transactional callers persist only; reconciliation covers a missed post-commit wakeup. */
export async function enqueueJob(input: EnqueueJobInput, executor: DbExecutor = db): Promise<WorkflowJobRow | null> {
  return withAsyncSpan(
    'zenith.workflow.job.enqueue',
    async () => {
      const insertion = executor.insert(workflowJobs).values(jobValues(input));
      const [row] = input.idempotencyKey
        ? await insertion.onConflictDoNothing({ target: workflowJobs.idempotencyKey }).returning()
        : await insertion.returning();
      if (row) {
        if (executor === db) scheduleJobPickup(row.id, row.runAt);
        else rememberWorkflowJobPickup(executor, row.id, row.runAt);
      }
      return row ?? null;
    },
    {
      'zenith.async.kind': 'workflow_job_enqueue',
      'zenith.workflow.job_type': input.jobType,
      'zenith.workflow.transactional': executor !== db,
    },
  );
}

async function closeExecution(
  tx: DbExecutor,
  token: string | null,
  status: 'succeeded' | 'failed' | 'skipped' | 'canceled',
  detail: WorkflowJobResult & { errorMessage?: string | null } = {},
) {
  if (!token) return;
  await tx
    .update(workflowJobExecutions)
    .set({
      status,
      finishedAt: dbNow,
      ...(detail.responseStatus != null
        ? {
            effectStatus:
              detail.responseStatus >= 200 && detail.responseStatus < 400
                ? ('confirmed_success' as const)
                : isIndeterminateExternalStatus(detail.responseStatus)
                  ? ('sent_unknown' as const)
                  : ('confirmed_failure' as const),
          }
        : {}),
      durationMs: sql`greatest(0, floor(extract(epoch from (clock_timestamp() - ${workflowJobExecutions.startedAt})) * 1000))::integer`,
      ...(detail.requestUrl !== undefined ? { requestUrl: detail.requestUrl } : {}),
      ...(detail.requestMethod !== undefined ? { requestMethod: detail.requestMethod } : {}),
      ...(detail.requestBody !== undefined ? { requestBody: detail.requestBody } : {}),
      ...(detail.responseStatus !== undefined ? { responseStatus: detail.responseStatus } : {}),
      ...(detail.responseBody !== undefined ? { responseBody: detail.responseBody } : {}),
      errorMessage: detail.errorMessage?.slice(0, 2048) ?? null,
    })
    .where(and(eq(workflowJobExecutions.leaseToken, token), eq(workflowJobExecutions.status, 'running')));
}

async function hasUncertainExternalEffect(
  tx: DbExecutor,
  token: string | null,
  responseStatus?: number | null,
): Promise<boolean> {
  if (!token) return false;
  const [execution] = await tx
    .select({
      effectStatus: workflowJobExecutions.effectStatus,
      method: workflowJobExecutions.requestMethod,
      responseStatus: workflowJobExecutions.responseStatus,
    })
    .from(workflowJobExecutions)
    .where(eq(workflowJobExecutions.leaseToken, token))
    .limit(1);
  return (
    execution?.effectStatus === 'sent_unknown' &&
    !!execution?.method &&
    !['GET', 'HEAD', 'OPTIONS'].includes(execution.method.toUpperCase()) &&
    isIndeterminateExternalStatus(responseStatus ?? execution.responseStatus)
  );
}

export async function cancelJobs(
  filter: { taskId?: number; instanceId?: number; jobType?: WorkflowJobType; jobTypes?: readonly WorkflowJobType[] },
  executor: DbExecutor = db,
): Promise<number> {
  if (executor === db) return db.transaction((tx) => cancelJobs(filter, tx));
  const conds: SQL[] = [inArray(workflowJobs.status, ['pending', 'running', 'paused'])];
  if (filter.taskId != null) conds.push(eq(workflowJobs.taskId, filter.taskId));
  if (filter.instanceId != null) conds.push(instanceJobScope(executor, filter.instanceId));
  if (filter.jobType != null) conds.push(eq(workflowJobs.jobType, filter.jobType));
  if (filter.jobTypes?.length) conds.push(inArray(workflowJobs.jobType, [...filter.jobTypes]));
  if (conds.length === 1) return 0;
  // Completing an instance cancels other advancing jobs; its current owner finishes normally.
  const current = currentWorkflowJobContext();
  if (current && !current.signal.aborted) conds.push(ne(workflowJobs.id, current.job.id));
  const jobs = await executor
    .select({ id: workflowJobs.id, leaseToken: workflowJobs.leaseToken })
    .from(workflowJobs)
    .where(and(...conds))
    .orderBy(asc(workflowJobs.id))
    .for('update');
  if (!jobs.length) return 0;
  await executor
    .update(workflowJobs)
    .set({
      status: 'canceled',
      generation: sql`${workflowJobs.generation} + 1`,
      pausedRemainingMs: null,
      ...clearedLease,
    })
    .where(
      inArray(
        workflowJobs.id,
        jobs.map((job) => job.id),
      ),
    );
  for (const job of jobs) await closeExecution(executor, job.leaseToken, 'canceled', { errorMessage: 'Job canceled' });
  return jobs.length;
}

function instanceJobScope(executor: DbExecutor, instanceId: number) {
  // Earlier reminder and transfer continuations stored only their task ID.
  return or(
    eq(workflowJobs.instanceId, instanceId),
    and(
      eq(workflowJobs.jobType, 'task_timeout'),
      isNull(workflowJobs.instanceId),
      isNull(workflowJobs.tenantId),
      inArray(
        workflowJobs.taskId,
        executor.select({ id: workflowTasks.id }).from(workflowTasks).where(eq(workflowTasks.instanceId, instanceId)),
      ),
    ),
  )!;
}

export async function pauseInstanceJobs(
  tx: DbExecutor,
  instanceId: number,
  jobTypes: readonly WorkflowJobType[],
): Promise<void> {
  const jobs = await tx
    .select({
      id: workflowJobs.id,
      status: workflowJobs.status,
      generation: workflowJobs.generation,
      leaseToken: workflowJobs.leaseToken,
    })
    .from(workflowJobs)
    .where(
      and(
        instanceJobScope(tx, instanceId),
        inArray(workflowJobs.jobType, [...jobTypes]),
        inArray(workflowJobs.status, ['pending', 'running']),
      ),
    )
    .orderBy(asc(workflowJobs.id))
    .for('update');
  if (!jobs.length) return;
  for (const job of jobs) {
    const uncertain = job.status === 'running' && (await hasUncertainExternalEffect(tx, job.leaseToken));
    const message = uncertain ? '外部操作结果待确认：实例挂起时外部写请求仍在执行或结果未知' : 'Instance paused';
    await tx
      .update(workflowJobs)
      .set(
        uncertain
          ? {
              status: 'dead',
              effectStatus: 'sent_unknown',
              generation: sql`${workflowJobs.generation} + 1`,
              pausedRemainingMs: null,
              lastError: message,
              ...clearedLease,
            }
          : {
              attempts: sql`greatest(${workflowJobs.attempts} - case when ${workflowJobs.status} = 'running' then 1 else 0 end, 0)`,
              status: 'paused',
              generation: sql`${workflowJobs.generation} + 1`,
              ...clearedLease,
              pausedRemainingMs: sql`greatest(0, floor(extract(epoch from (${workflowJobs.runAt} - clock_timestamp())) * 1000))::bigint`,
            },
      )
      .where(
        and(
          eq(workflowJobs.id, job.id),
          eq(workflowJobs.generation, job.generation),
          eq(workflowJobs.status, job.status),
        ),
      );
    await closeExecution(tx, job.leaseToken, 'failed', { errorMessage: message });
  }
}

export async function resumeInstanceJobs(tx: DbExecutor, instanceId: number, jobTypes: readonly WorkflowJobType[]) {
  return tx
    .update(workflowJobs)
    .set({
      status: 'pending',
      generation: sql`${workflowJobs.generation} + 1`,
      ...clearedLease,
      runAt: sql`clock_timestamp() + coalesce(${workflowJobs.pausedRemainingMs}, 0) * interval '1 millisecond'`,
      pausedRemainingMs: null,
    })
    .where(
      and(
        instanceJobScope(tx, instanceId),
        inArray(workflowJobs.jobType, [...jobTypes]),
        eq(workflowJobs.status, 'paused'),
      ),
    )
    .returning({ id: workflowJobs.id, runAt: workflowJobs.runAt });
}

export async function retryJob(
  id: number,
  opts?: { payload?: Record<string, unknown>; runAt?: Date },
  executor: DbExecutor = db,
): Promise<WorkflowJobRow | null> {
  return withAsyncSpan(
    'zenith.workflow.job.retry',
    async () => {
      const [candidate] = await executor.select().from(workflowJobs).where(eq(workflowJobs.id, id)).limit(1);
      if (candidate?.effectStatus === 'sent_unknown')
        throw new HTTPException(409, { message: '外部操作结果待确认，禁止普通重试；请先核对外部结果' });
      const [row] = await executor
        .update(workflowJobs)
        .set({
          status: 'pending',
          generation: sql`${workflowJobs.generation} + 1`,
          attempts: 0,
          lastError: null,
          result: null,
          pausedRemainingMs: null,
          ...clearedLease,
          runAt: opts?.runAt ?? new Date(),
          ...(opts?.payload
            ? { payload: opts.payload, operationKey: randomUUID(), effectStatus: 'not_started' as const }
            : {}),
        })
        .where(
          and(
            eq(workflowJobs.id, id),
            inArray(workflowJobs.status, ['failed', 'dead', 'canceled']),
            ne(workflowJobs.effectStatus, 'sent_unknown'),
          ),
        )
        .returning();
      if (row) {
        if (executor === db) scheduleJobPickup(row.id, row.runAt);
        else rememberWorkflowJobPickup(executor, row.id, row.runAt);
      }
      return row ?? null;
    },
    { 'zenith.async.kind': 'workflow_job_retry' },
  );
}

export async function skipJob(id: number): Promise<WorkflowJobRow | null> {
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(workflowJobs).where(eq(workflowJobs.id, id)).for('update');
    if (!job || !['pending', 'running', 'paused', 'failed', 'dead'].includes(job.status)) return null;
    const [row] = await tx
      .update(workflowJobs)
      .set({
        status: 'canceled',
        generation: sql`${workflowJobs.generation} + 1`,
        pausedRemainingMs: null,
        ...clearedLease,
      })
      .where(eq(workflowJobs.id, id))
      .returning();
    await closeExecution(tx, job.leaseToken, 'canceled', { errorMessage: 'Job canceled by operator' });
    if (row) await runJobSettlement(tx, row);
    return row;
  });
}

export interface ClaimedJob {
  job: WorkflowJobRow;
  executionId: number;
}

/** Weighted lanes isolate flow advancement from slow outbound/event work. Every fourth
 * claim takes the oldest due row regardless of priority, so continuous urgent traffic
 * cannot permanently starve ordinary jobs. No ID cursor: retries and timers can move back. */
const FLOW_JOB_TYPES: WorkflowJobType[] = [
  'subprocess_spawn',
  'subprocess_join',
  'delay_wake',
  'task_timeout',
  'schedule_launch',
];
const claimTurns = { flow: 0, outbound: 0, all: 0 };
export async function claimDueWorkflowJobs(available: number, lane?: 'flow' | 'outbound'): Promise<ClaimedJob[]> {
  if (available <= 0) return [];
  return db.transaction(async (tx) => {
    const claimed: ClaimedJob[] = [];
    for (let slot = 0; slot < available; slot++) {
      const turn = claimTurns[lane ?? 'all']++ % 4;
      const due = and(
        eq(workflowJobs.status, 'pending'),
        lte(workflowJobs.runAt, dbNow),
        sql`${workflowJobs.attempts} < ${workflowJobs.maxAttempts}`,
        lane === 'flow'
          ? and(inArray(workflowJobs.jobType, FLOW_JOB_TYPES), ne(workflowJobs.jobType, 'delay_wake'))
          : lane === 'outbound'
            ? notInArray(workflowJobs.jobType, FLOW_JOB_TYPES)
            : undefined,
      );
      const order =
        turn === 3
          ? [asc(workflowJobs.runAt), asc(workflowJobs.id)]
          : [asc(workflowJobs.priority), asc(workflowJobs.runAt), asc(workflowJobs.id)];
      const [candidate] = await tx
        .select({ id: workflowJobs.id })
        .from(workflowJobs)
        .where(due)
        .orderBy(...order)
        .limit(1)
        .for('update', { skipLocked: true });
      if (!candidate) break;
      const row = await claimJob(candidate.id, tx);
      if (row) claimed.push(row);
    }
    return claimed;
  });
}

const delayCandidates = sql`${workflowJobs.status} = 'pending' AND ${workflowJobs.jobType} = 'delay_wake' AND ${workflowJobs.attempts} < ${workflowJobs.maxAttempts}`;

export async function nextDelayJobDueMs(): Promise<number | null> {
  const [next] = await db
    .select({
      ms: sql<number>`ceil(extract(epoch from (${workflowJobs.runAt} - clock_timestamp())) * 1000)::double precision`,
    })
    .from(workflowJobs)
    .where(delayCandidates)
    .orderBy(asc(workflowJobs.runAt))
    .limit(1);
  return next?.ms ?? null;
}

function jobClaimFields(token: string | SQL) {
  return {
    status: 'running' as const,
    lockedAt: dbNow,
    lockedBy: WORKER_ID,
    leaseToken: token,
    leaseUntil: sql`clock_timestamp() + ${WORKFLOW_JOB_LEASE_MS} * interval '1 millisecond'`,
    executionDeadline: sql`clock_timestamp() + ${workflowJobs.executionTimeoutMs} * interval '1 millisecond'`,
    attempts: sql`${workflowJobs.attempts} + 1`,
  };
}

function jobAttempt(job: WorkflowJobRow) {
  return {
    jobId: job.id,
    jobType: job.jobType,
    attempt: job.attempts,
    generation: job.generation,
    leaseToken: job.leaseToken!,
    status: 'running' as const,
    scheduledAt: job.runAt,
    startedAt: job.lockedAt,
    tenantId: job.tenantId,
  };
}

/** Only claim free execution slots. The lease and its attempt become visible together. */
export async function claimDueDelayJobs(available: number): Promise<ClaimedJob[]> {
  if (available <= 0) return [];
  return withAsyncSpan(
    'zenith.workflow.delay.claim',
    () =>
      db.transaction(async (tx) => {
        const candidates = tx
          .select({ id: workflowJobs.id })
          .from(workflowJobs)
          .where(and(delayCandidates, lte(workflowJobs.runAt, sql`statement_timestamp()`)))
          .orderBy(asc(workflowJobs.runAt), asc(workflowJobs.priority), asc(workflowJobs.id))
          .limit(available)
          .for('update', { skipLocked: true });
        const jobs = await tx
          .update(workflowJobs)
          .set(jobClaimFields(sql`gen_random_uuid()::text`))
          .where(inArray(workflowJobs.id, candidates))
          .returning();
        if (!jobs.length) return [];
        const attempts = await tx
          .insert(workflowJobExecutions)
          .values(jobs.map(jobAttempt))
          .returning({ id: workflowJobExecutions.id, jobId: workflowJobExecutions.jobId });
        const executions = new Map(attempts.map((attempt) => [attempt.jobId, attempt.id]));
        return jobs.map((job) => ({ job, executionId: executions.get(job.id)! }));
      }),
    { 'zenith.async.kind': 'workflow_delay_claim' },
  );
}

async function claimJob(jobId: number, executor?: DbTransaction): Promise<ClaimedJob | null> {
  const claim = async (tx: DbTransaction) => {
    const token = randomUUID();
    const [claimed] = await tx
      .update(workflowJobs)
      .set(jobClaimFields(token))
      .where(
        and(
          eq(workflowJobs.id, jobId),
          eq(workflowJobs.status, 'pending'),
          lte(workflowJobs.runAt, dbNow),
          sql`${workflowJobs.attempts} < ${workflowJobs.maxAttempts}`,
        ),
      )
      .returning();
    if (!claimed) return null;
    let job = claimed;
    // 老版续期作业只记录 taskId。领取事务不锁实例，补齐后业务事务仍按实例 → 作业加锁。
    if (job.jobType === 'task_timeout' && job.instanceId === null && job.tenantId === null && job.taskId !== null) {
      const [scope] = await tx
        .select({
          instanceId: workflowTasks.instanceId,
          nodeKey: workflowTasks.nodeKey,
          tenantId: workflowInstances.tenantId,
        })
        .from(workflowTasks)
        .innerJoin(workflowInstances, eq(workflowInstances.id, workflowTasks.instanceId))
        .where(eq(workflowTasks.id, job.taskId))
        .limit(1);
      if (scope) [job] = await tx.update(workflowJobs).set(scope).where(eq(workflowJobs.id, job.id)).returning();
    }
    const [execution] = await tx
      .insert(workflowJobExecutions)
      .values(jobAttempt(job))
      .returning({ id: workflowJobExecutions.id });
    return { job, executionId: execution.id };
  };
  return withAsyncSpan('zenith.workflow.job.claim', () => (executor ? claim(executor) : db.transaction(claim)), {
    'zenith.async.kind': 'workflow_job_claim',
    'zenith.workflow.job_id': jobId,
    'zenith.workflow.transactional': Boolean(executor),
  });
}

async function finishJob(context: WorkflowJobContext, error: unknown, result: WorkflowJobResult = {}): Promise<void> {
  const succeeded = !error || error instanceof WorkflowJobSkip;
  const permanent =
    error instanceof WorkflowJobPermanentError || (error instanceof WorkflowJobError && error.permanent);
  const row = await db.transaction(async (tx) => {
    const originalMessage = error instanceof Error ? error.message : error ? String(error) : null;
    const sourceDetail = error instanceof WorkflowJobError ? (error.detail ?? {}) : result;
    const uncertain =
      !succeeded && (await hasUncertainExternalEffect(tx, context.leaseToken, sourceDetail.responseStatus));
    const retry = !succeeded && !permanent && !uncertain && context.attempt < context.job.maxAttempts;
    const message = uncertain ? `外部操作结果待确认：${originalMessage ?? '执行中断'}` : originalMessage;
    const detail = { ...sourceDetail, errorMessage: message };
    const [updated] = await tx
      .update(workflowJobs)
      .set({
        status: succeeded ? 'succeeded' : retry ? 'pending' : 'dead',
        ...clearedLease,
        effectStatus: uncertain
          ? 'sent_unknown'
          : sourceDetail.responseStatus != null
            ? succeeded
              ? 'confirmed_success'
              : 'confirmed_failure'
            : context.job.effectStatus,
        lastError: message?.slice(0, 2048) ?? null,
        result: succeeded ? (result.result ?? null) : null,
        ...(retry
          ? { runAt: sql`clock_timestamp() + ${computeBackoffMs(context.attempt)} * interval '1 millisecond'` }
          : {}),
      })
      .where(ownedJobCondition(context, !(error instanceof WorkflowJobDeadlineError)))
      .returning();
    if (!updated) return null;
    await closeExecution(
      tx,
      context.leaseToken,
      error instanceof WorkflowJobSkip ? 'skipped' : succeeded ? 'succeeded' : 'failed',
      detail,
    );
    await runJobSettlement(tx, updated);
    return updated;
  });
  if (row?.status === 'pending') scheduleJobPickup(row.id, row.runAt);
}

export async function executeClaimedJob(claimed: ClaimedJob): Promise<void> {
  const scope =
    claimed.job.tenantId != null
      ? ({ mode: 'tenant', tenantId: claimed.job.tenantId, reason: 'workflow-job' } as const)
      : ({ mode: 'system', reason: 'workflow-job-platform' } as const);
  return withDbScope(scope, () => executeClaimedJobWithScope(claimed));
}

async function executeClaimedJobWithScope({ job, executionId }: ClaimedJob): Promise<void> {
  const controller = new AbortController();
  const context: WorkflowJobContext = {
    job,
    executionId,
    attempt: job.attempts,
    payload: (job.payload ?? {}) as Record<string, unknown>,
    generation: job.generation,
    leaseToken: job.leaseToken!,
    executionDeadline: job.executionDeadline!,
    operationKey: job.operationKey,
    signal: controller.signal,
  };
  let heartbeatBusy = false;
  const heartbeat = setInterval(() => {
    if (heartbeatBusy || controller.signal.aborted) return;
    heartbeatBusy = true;
    void db
      .update(workflowJobs)
      .set({
        leaseUntil: sql`least(clock_timestamp() + ${WORKFLOW_JOB_LEASE_MS} * interval '1 millisecond', ${workflowJobs.executionDeadline})`,
      })
      .where(ownedJobCondition(context))
      .returning({ id: workflowJobs.id })
      .then((rows) => {
        if (!rows.length)
          controller.abort(
            Date.now() >= context.executionDeadline.getTime()
              ? new WorkflowJobDeadlineError()
              : new WorkflowJobLeaseLostError(),
          );
      })
      .catch(() => controller.abort(new WorkflowJobLeaseLostError('Workflow job heartbeat failed')))
      .finally(() => {
        heartbeatBusy = false;
      });
  }, WORKFLOW_JOB_HEARTBEAT_MS);
  heartbeat.unref?.();
  const deadline = setTimeout(
    () => controller.abort(new WorkflowJobDeadlineError()),
    Math.max(0, job.executionDeadline!.getTime() - Date.now()),
  );
  deadline.unref?.();
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  void aborted.catch(() => undefined);
  try {
    const handler =
      job.effectStatus === 'confirmed_success' && job.effectEvidence
        ? (await import('./handlers/confirmed-result')).reconcileConfirmedExternalResult
        : getJobHandler(job.jobType);
    if (!handler) throw new WorkflowJobPermanentError(`Unregistered workflow handler: ${job.jobType}`);
    const work = runWithPersistedOtelContext(job, () =>
      runWithWorkflowJobContext(context, () =>
        runWithCorrelationId(job.correlationId ?? randomUUID(), () =>
          runWithParentRef(`job:${job.id}`, () =>
            withAsyncSpan('zenith.workflow.job', () => handler(context), {
              'zenith.async.kind': 'workflow_job',
              'zenith.workflow.job_type': job.jobType,
              'zenith.workflow.attempt': job.attempts,
            }),
          ),
        ),
      ),
    );
    const result = (await Promise.race([work, aborted])) ?? {};
    await flushWorkflowJobEffects(context);
    await finishJob(context, null, result);
  } catch (error) {
    let failure = error;
    try {
      await flushWorkflowJobEffects(context);
    } catch (effectError) {
      failure = effectError;
    }
    if (!(failure instanceof WorkflowJobLeaseLostError)) await finishJob(context, failure);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    if (!controller.signal.aborted) controller.abort(new WorkflowJobLeaseLostError('Workflow job attempt finished'));
  }
}

/** This worker entry is the only production path that executes handlers. */
export async function runJob(jobId: number): Promise<void> {
  const claimed = await claimJob(jobId);
  if (claimed) await executeClaimedJob(claimed);
}

export interface DrainableFilter {
  jobTypes?: WorkflowJobType[];
  instanceId?: number;
  olderThanMinutes?: number;
  scope?: SQL;
}
export interface DrainWorkflowJobsOptions extends DrainableFilter {
  batch?: number;
  limit?: number;
}

function extraConditions(filter: DrainableFilter): SQL[] {
  const conds: SQL[] = filter.scope ? [filter.scope] : [];
  if (filter.jobTypes?.length) conds.push(inArray(workflowJobs.jobType, filter.jobTypes));
  if (filter.instanceId != null) conds.push(eq(workflowJobs.instanceId, filter.instanceId));
  if (filter.olderThanMinutes != null && filter.olderThanMinutes > 0) {
    conds.push(lte(workflowJobs.createdAt, sql`clock_timestamp() - ${filter.olderThanMinutes} * interval '1 minute'`));
  }
  return conds;
}

export function expiredWorkflowJobCondition() {
  return and(
    eq(workflowJobs.status, 'running'),
    or(
      isNull(workflowJobs.leaseUntil),
      lte(workflowJobs.leaseUntil, dbNow),
      lte(workflowJobs.executionDeadline, dbNow),
    ),
  );
}

async function recoverExpiredJobs(
  tx: DbTransaction,
  filter: DrainableFilter,
  limit: number,
): Promise<{
  recovered: number;
  dead: number;
  wakeups: Array<{ id: number; runAt: Date }>;
}> {
  const expired = await tx
    .select()
    .from(workflowJobs)
    .where(and(expiredWorkflowJobCondition(), ...extraConditions(filter)))
    .orderBy(asc(workflowJobs.id))
    .limit(limit)
    .for('update', { skipLocked: true });
  let dead = 0;
  let recovered = 0;
  const wakeups: Array<{ id: number; runAt: Date }> = [];
  for (const job of expired) {
    const uncertain = await hasUncertainExternalEffect(tx, job.leaseToken);
    const exhausted = uncertain || job.attempts >= job.maxAttempts;
    const message = uncertain
      ? '外部操作结果待确认：执行租约或执行时限已过期'
      : 'Workflow job lease or execution deadline expired';
    const [updated] = await tx
      .update(workflowJobs)
      .set({
        status: exhausted ? 'dead' : 'pending',
        pausedRemainingMs: null,
        ...(uncertain ? { effectStatus: 'sent_unknown' as const } : {}),
        ...clearedLease,
        runAt: dbNow,
        lastError: message,
      })
      .where(
        and(eq(workflowJobs.id, job.id), eq(workflowJobs.generation, job.generation), expiredWorkflowJobCondition()),
      )
      .returning();
    if (!updated) continue;
    recovered++;
    await closeExecution(tx, job.leaseToken, 'failed', { errorMessage: message });
    await runJobSettlement(tx, updated);
    if (updated.status === 'dead') dead++;
    else wakeups.push({ id: updated.id, runAt: updated.runAt });
  }
  return { recovered, dead, wakeups };
}

/** Reconcile expired leases and publish wakeups without executing handlers. */
export async function drainWorkflowJobs(
  opts: DrainWorkflowJobsOptions = {},
): Promise<{ recovered: number; requeued: number; dead: number }> {
  const limit = Math.max(1, Math.min(opts.limit ?? opts.batch ?? 200, 1000));
  const recovery = await withAsyncSpan(
    'zenith.workflow.job.recover_expired',
    () => db.transaction((tx) => recoverExpiredJobs(tx, opts, limit)),
    {
      'zenith.async.kind': 'workflow_job_lease_recovery',
      'zenith.workflow.recovery_limit': limit,
    },
  );
  const remaining = Math.max(0, limit - recovery.recovered);
  const recoveredIds = recovery.wakeups.map((job) => job.id);
  const pending =
    remaining === 0
      ? []
      : await db
          .select({ id: workflowJobs.id, runAt: workflowJobs.runAt })
          .from(workflowJobs)
          .where(
            and(
              eq(workflowJobs.status, 'pending'),
              lte(workflowJobs.runAt, dbNow),
              recoveredIds.length ? notInArray(workflowJobs.id, recoveredIds) : undefined,
              ...extraConditions(opts),
            ),
          )
          .orderBy(asc(workflowJobs.priority), asc(workflowJobs.runAt))
          .limit(remaining);
  const count = recovery.wakeups.length + pending.length;
  const requeued = count && (await publishWorkflowJobPickup()) ? count : 0;
  return { recovered: recovery.recovered, dead: recovery.dead, requeued };
}

export async function previewDrainableJobs(filter: DrainableFilter & { sampleLimit?: number }) {
  const extra = extraConditions(filter);
  const due = and(eq(workflowJobs.status, 'pending'), lte(workflowJobs.runAt, dbNow), ...extra);
  const later = and(eq(workflowJobs.status, 'pending'), gt(workflowJobs.runAt, dbNow), ...extra);
  const expired = and(expiredWorkflowJobCondition(), ...extra);
  const [duePending, stuckRunning, scheduledLater, rows] = await Promise.all([
    db.$count(workflowJobs, due),
    db.$count(workflowJobs, expired),
    db.$count(workflowJobs, later),
    db
      .select({
        id: workflowJobs.id,
        jobType: workflowJobs.jobType,
        status: workflowJobs.status,
        instanceId: workflowJobs.instanceId,
        correlationId: workflowJobs.correlationId,
        attempts: workflowJobs.attempts,
        runAt: workflowJobs.runAt,
        createdAt: workflowJobs.createdAt,
        lastError: workflowJobs.lastError,
      })
      .from(workflowJobs)
      .where(or(due, expired))
      .orderBy(asc(workflowJobs.runAt))
      .limit(filter.sampleLimit ?? 10),
  ]);
  return {
    duePending,
    stuckRunning,
    scheduledLater,
    sample: rows.map((row) => ({
      ...row,
      runAt: formatDateTime(row.runAt),
      createdAt: formatDateTime(row.createdAt),
    })),
  };
}
