import type { NewWorkflowJob } from '../../db/schema';
import { currentCorrelationId, currentParentRef } from '../context';
import { currentPersistedOtelContext } from '../telemetry-context';
import type { EnqueueJobInput } from './engine';
import { WORKFLOW_JOB_EXECUTION_TIMEOUT_MS } from './types';

export function jobValues(input: EnqueueJobInput): NewWorkflowJob {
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
