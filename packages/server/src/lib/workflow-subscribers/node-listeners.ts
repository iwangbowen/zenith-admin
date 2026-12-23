/** Node listeners are independent outbound jobs; preparing them never executes HTTP. */
import { isPlainObject } from '@zenith/shared/core';
import { enqueueJob } from '../workflow-jobs/engine';
import { registerWorkflowEventConsumer } from '../workflow-event-consumer';
import type { WorkflowTaskEventPayload } from '@zenith/shared/workflow';

const listenerEvents = {
  'task.created': 'onCreate',
  'task.approved': 'onApprove',
  'task.rejected': 'onReject',
} as const;
const listenerEventFor = (event: WorkflowTaskEventPayload) => listenerEvents[event.type as keyof typeof listenerEvents];
const accepts = (listener: unknown, event: string) =>
  isPlainObject(listener) && Array.isArray(listener.events) && listener.events.includes(event);

export function registerNodeListenersSubscriber(): void {
  registerWorkflowEventConsumer(
    'workflow.node-listeners',
    ['task.created', 'task.approved', 'task.rejected'],
    async (tx, event, fact) => {
      const listenerEvent = listenerEventFor(event);
      const listeners = Array.isArray(fact.scope.nodeListeners) ? fact.scope.nodeListeners : [];
      const jobIds: number[] = [];
      for (const [position, listener] of listeners.entries()) {
        if (!accepts(listener, listenerEvent)) continue;
        const job = await enqueueJob(
          {
            jobType: 'node_listener_delivery',
            instanceId: event.instanceId,
            taskId: event.task.id,
            nodeKey: event.task.nodeKey,
            tenantId: event.tenantId,
            maxAttempts: 3,
            executionTimeoutMs: 15_000,
            idempotencyKey: `node-listener:${event.eventId}:${position}`,
            correlationId: event.eventId,
            payload: { event, listener, listenerEvent },
          },
          tx,
        );
        if (job) jobIds.push(job.id);
      }
      return jobIds.length
        ? { outcome: 'handed_off', refs: { jobIds } }
        : { outcome: 'skipped', reason: 'no matching node listeners' };
    },
    {
      skipPublication: (event, scope) =>
        !Array.isArray(scope.nodeListeners) ||
        !scope.nodeListeners.some((listener) => accepts(listener, listenerEventFor(event))),
    },
  );
}
