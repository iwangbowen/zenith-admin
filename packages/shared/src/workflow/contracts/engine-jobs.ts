import * as z from 'zod';
import {
  WORKFLOW_EXTERNAL_EFFECT_STATUSES,
  WORKFLOW_JOB_EXECUTION_STATUSES,
  WORKFLOW_JOB_STATUSES,
  WORKFLOW_JOB_TYPES,
} from '../constants';
import { workflowOutboundTraceFields } from './_common';
import { workflowDiagnosticBundleSchema } from './instance-ops';

// ─── 作业账本 ────────────────────────────────────────────────────────────────

export const workflowJobSchema = z
  .object({
    id: z.int(),
    jobType: z.enum(WORKFLOW_JOB_TYPES),
    status: z.enum(WORKFLOW_JOB_STATUSES),
    instanceId: z.int().nullable(),
    instanceTitle: z.string().nullable(),
    definitionName: z.string().nullable(),
    taskId: z.int().nullable(),
    nodeKey: z.string().nullable(),
    idempotencyKey: z.string().nullable(),
    correlationId: z.string().nullable(),
    payload: z.record(z.string(), z.unknown()),
    priority: z.int(),
    attempts: z.int(),
    maxAttempts: z.int(),
    generation: z.int().nonnegative().meta({ description: '当前执行轮次，人工重试时递增' }),
    executionTimeoutMs: z.int().positive().meta({ description: '单次执行时限（毫秒）' }),
    runAt: z.string(),
    lockedAt: z.string().nullable(),
    lockedBy: z.string().nullable().meta({ description: '当前持有该作业租约的 worker 节点（hostname:pid）' }),
    leaseUntil: z.string().nullable().meta({ description: '当前执行租约到期时间' }),
    executionDeadline: z.string().nullable().meta({ description: '当前执行的硬截止时间' }),
    effectStatus: z.enum(WORKFLOW_EXTERNAL_EFFECT_STATUSES),
    effectEvidence: z.string().nullable(),
    capabilities: z.object({
      retry: z.boolean(),
      cancel: z.boolean(),
      confirmResult: z.boolean(),
      reason: z.string().nullable(),
    }),
    lastError: z.string().nullable(),
    result: z.record(z.string(), z.unknown()).nullable(),
    tenantId: z.int().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'WorkflowJob' });

export type WorkflowJob = z.infer<typeof workflowJobSchema>;

export const workflowJobExecutionSchema = z
  .object({
    id: z.int(),
    jobId: z.int(),
    jobType: z.enum(WORKFLOW_JOB_TYPES),
    attempt: z.int(),
    generation: z.int().nonnegative(),
    status: z.enum(WORKFLOW_JOB_EXECUTION_STATUSES),
    ...workflowOutboundTraceFields,
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'WorkflowJobExecution' });

export type WorkflowJobExecution = z.infer<typeof workflowJobExecutionSchema>;

export const workflowJobDetailSchema = workflowJobSchema
  .extend({
    executions: z.array(workflowJobExecutionSchema),
  })
  .meta({ id: 'WorkflowJobDetail' });

export type WorkflowJobDetail = z.infer<typeof workflowJobDetailSchema>;

/** 链路视图：同一 correlationId 关联的全部作业（一次操作的完整异步 fan-out）+ 执行明细 + 状态统计 */
export const workflowJobChainSchema = z
  .object({
    correlationId: z.string(),
    jobs: z.array(workflowJobDetailSchema),
    stats: z.object({
      total: z.int(),
      pending: z.int(),
      running: z.int(),
      paused: z.int(),
      succeeded: z.int(),
      failed: z.int(),
      dead: z.int(),
      canceled: z.int(),
      instanceIds: z.array(z.int()).meta({ description: '链路涉及的实例 ID（跨实例 / 子流程时 > 1）' }),
    }),
  })
  .meta({ id: 'WorkflowJobChain' });

export type WorkflowJobChain = z.infer<typeof workflowJobChainSchema>;

/** correlationId 诊断包：作业链路 + 该 correlationId 涉及的各实例诊断包 */
export const workflowTraceDiagnosticBundleSchema = z
  .object({
    correlationId: z.string(),
    generatedAt: z.string(),
    chain: workflowJobChainSchema,
    instances: z.array(workflowDiagnosticBundleSchema),
  })
  .meta({ id: 'WorkflowTraceDiagnosticBundle' });

export type WorkflowTraceDiagnosticBundle = z.infer<typeof workflowTraceDiagnosticBundleSchema>;

/** 按作业类型聚合的状态计数（作业账本 Tab 徽标） */
export const workflowJobSummaryItemSchema = z
  .object({
    jobType: z.enum(WORKFLOW_JOB_TYPES),
    total: z.int(),
    pending: z.int(),
    running: z.int(),
    paused: z.int(),
    succeeded: z.int(),
    failed: z.int(),
    dead: z.int(),
    canceled: z.int(),
  })
  .meta({ id: 'WorkflowJobSummaryItem' });

export type WorkflowJobSummaryItem = z.infer<typeof workflowJobSummaryItemSchema>;

export const workflowJobBatchResultSchema = z
  .object({
    total: z.int(),
    success: z.int(),
    skipped: z.int(),
  })
  .meta({ id: 'WorkflowJobBatchResult' });

export type WorkflowJobBatchResult = z.infer<typeof workflowJobBatchResultSchema>;

export const workflowJobReplayPreviewSchema = z
  .object({
    matched: z.int(),
    previewToken: z.string(),
    sampleIds: z.array(z.int()),
  })
  .meta({ id: 'WorkflowJobReplayPreview' });

export type WorkflowJobReplayPreview = z.infer<typeof workflowJobReplayPreviewSchema>;

/** 死信重放结果（含匹配总数与实际生效限流） */
export const workflowJobReplayResultSchema = workflowJobBatchResultSchema
  .extend({
    matched: z.int(),
    ratePerSecond: z.int(),
    limit: z.int(),
  })
  .meta({ id: 'WorkflowJobReplayResult' });

export type WorkflowJobReplayResult = z.infer<typeof workflowJobReplayResultSchema>;
