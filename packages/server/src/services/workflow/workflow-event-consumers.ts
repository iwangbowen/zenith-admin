import { registerWorkflowEventConsumer } from '../../lib/workflow-event-consumer';
import { readEventBatchConfiguration } from '../../lib/domain-events/context';
import { registerNotificationWorkflowSubscriber } from '../../lib/workflow-subscribers/notification';
import { registerChatWorkflowSubscriber } from '../../lib/workflow-subscribers/chat';
import { registerNodeListenersSubscriber } from '../../lib/workflow-subscribers/node-listeners';
import { registerWsWorkflowSubscriber } from '../../lib/workflow-subscribers/ws';
import { registerWorkflowPrintArchiveSubscriber } from './workflow-print-archive';

let registered = false;
export function registerWorkflowEventConsumers(): void {
  if (registered) return;
  registered = true;
  registerNotificationWorkflowSubscriber();
  registerChatWorkflowSubscriber();
  registerNodeListenersSubscriber();
  registerWsWorkflowSubscriber();
  registerWorkflowPrintArchiveSubscriber();
  registerWorkflowEventConsumer(
    'workflow.automations',
    ['instance.created', 'instance.approved', 'instance.rejected', 'instance.withdrawn'],
    async (tx, event) => {
      const result = await (
        await import('./workflow-automation-runtime')
      ).enqueueWorkflowAutomationsForEventWithin(tx, event);
      return result.jobId
        ? { outcome: 'handed_off', refs: { jobId: result.jobId } }
        : { outcome: 'skipped', reason: 'no automation actions' };
    },
  );
  registerWorkflowEventConsumer(
    'workflow.webhooks',
    [
      'instance.created',
      'instance.approved',
      'instance.rejected',
      'instance.withdrawn',
      'instance.returned',
      'task.created',
      'task.assigned',
      'task.approved',
      'task.rejected',
      'task.skipped',
      'task.transferred',
      'task.addSigned',
      'task.reduceSigned',
      'task.urged',
      'node.entered',
      'node.left',
    ],
    async (tx, event) => {
      const enabled = await readEventBatchConfiguration(
        `workflow-webhook:${JSON.stringify([event.tenantId, event.definitionId])}`,
        async () =>
          (await import('./workflow-event-subscriptions.service')).findEnabledWorkflowSubscriptions(
            { definitionId: event.definitionId, tenantId: event.tenantId },
            tx,
          ),
      );
      const subscriptions = enabled.filter((sub) => Array.isArray(sub.events) && sub.events.includes(event.type));
      const jobIds: number[] = [];
      for (const sub of subscriptions) {
        const job = await (
          await import('../../lib/workflow-jobs/engine')
        ).enqueueJob(
          {
            jobType: 'webhook_delivery',
            instanceId: event.instanceId,
            taskId: 'task' in event ? event.task.id : null,
            tenantId: event.tenantId,
            maxAttempts: 5,
            idempotencyKey: `webhook:${event.eventId}:${sub.id}`,
            correlationId: event.eventId,
            payload: {
              subscriptionId: sub.id,
              event,
              subscriptionSnapshot: {
                url: sub.url,
                headers: sub.headers,
                signMode: sub.signMode,
                connectorId: sub.connectorId,
              },
            },
          },
          tx,
        );
        if (job) jobIds.push(job.id);
      }
      return subscriptions.length
        ? { outcome: 'handed_off', refs: { jobIds } }
        : { outcome: 'skipped', reason: 'no matching workflow subscriptions' };
    },
  );
}
