/** Persist the analytics fact in the same transaction as the delivery receipt. */
import type { PaymentEvent } from '../../lib/payment-event';
import type { WorkflowEvent } from '@zenith/shared/workflow';
import { WORKFLOW_EVENT_TYPES } from '@zenith/shared/workflow';
import { registerEventConsumer } from '../../lib/domain-events/registry';
import type { OutboxEventRow } from '../../db/schema/event-outbox';
import { formatDateTime } from '../../lib/datetime';
import { registerWorkflowEventConsumer } from '../../lib/workflow-event-consumer';
import logger from '../../lib/logger';

let registered = false;

function mapPaymentProperties(e: PaymentEvent): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    orderNo: e.orderNo,
    bizType: e.bizType,
    bizId: e.bizId,
    channel: e.channel,
    amount: e.amount,
  };
  if (e.refundNo !== undefined) properties.refundNo = e.refundNo;
  if (e.refundAmount !== undefined) properties.refundAmount = e.refundAmount;
  return properties;
}

function resolveWorkflowUserId(event: WorkflowEvent): number | null {
  if (event.actor?.userId != null) return event.actor.userId;
  if ('instance' in event) return event.instance.initiatorId ?? null;
  if ('task' in event) return event.task.assigneeId ?? null;
  return null;
}

function mapWorkflowProperties(event: WorkflowEvent): Record<string, unknown> {
  if ('instance' in event)
    return { instanceId: event.instanceId, definitionId: event.definitionId, status: event.instance.status };
  if ('nodeKey' in event)
    return { instanceId: event.instanceId, nodeKey: event.nodeKey, nodeName: event.nodeName, nodeType: event.nodeType };
  return {
    instanceId: event.instanceId,
    taskId: event.task.id,
    nodeKey: event.task.nodeKey,
    status: event.task.status,
  };
}

function workflowAnalyticsInput(event: WorkflowEvent, fact: OutboxEventRow) {
  return {
    eventName: `workflow.${event.type}`,
    eventId: event.eventId,
    occurredAt: fact.occurredAt,
    tenantId: fact.tenantId,
    userId: resolveWorkflowUserId(event),
    displayName: event.actor?.name ?? null,
    properties: mapWorkflowProperties(event),
  };
}

export function registerAnalyticsServerEventSubscribers(): void {
  if (registered) return;
  registered = true;

  registerEventConsumer({
    key: 'payment.analytics',
    lane: 'analytics',
    after: ['payment.local-settlement'],
    matches: (event) => event.domain === 'payment',
    handle: async (tx, fact) => {
      const payload = fact.payload as unknown as PaymentEvent;
      const event: PaymentEvent = { ...payload, eventId: fact.eventId, occurredAt: formatDateTime(fact.occurredAt) };
      await (
        await import('./analytics-server-events.service')
      ).persistServerEvent(
        {
          eventName: event.type,
          eventId: event.eventId,
          occurredAt: fact.occurredAt,
          tenantId: fact.tenantId,
          userId: event.userId ?? null,
          properties: mapPaymentProperties(event),
        },
        tx,
      );
      return { outcome: 'completed' };
    },
  });

  registerWorkflowEventConsumer(
    'workflow.analytics',
    WORKFLOW_EVENT_TYPES,
    async (tx, event, fact) => {
      await (
        await import('./analytics-server-events.service')
      ).persistServerEvent(workflowAnalyticsInput(event, fact), tx);
      return { outcome: 'completed' };
    },
    {
      lane: 'analytics',
      async handleBatch(tx, facts) {
        const { persistServerEventsWithin } = await import('./analytics-server-events.service');
        await persistServerEventsWithin(
          facts.map(({ event, fact }) => workflowAnalyticsInput(event, fact)),
          tx,
        );
        return facts.map(() => ({ outcome: 'completed' }));
      },
    },
  );

  registerEventConsumer({
    key: 'analytics.business-facts',
    lane: 'analytics',
    matches: (fact) => fact.domain === 'analytics',
    async handle(tx, fact) {
      const { userId, memberId, appId, properties } = fact.payload;
      await (
        await import('./analytics-server-events.service')
      ).persistServerEvent(
        {
          eventName: fact.eventType,
          eventId: fact.eventId,
          tenantId: fact.tenantId,
          occurredAt: fact.occurredAt,
          userId: typeof userId === 'number' ? userId : null,
          memberId: typeof memberId === 'number' ? memberId : null,
          appId: typeof appId === 'string' ? appId : undefined,
          properties: properties && typeof properties === 'object' ? (properties as Record<string, unknown>) : null,
        },
        tx,
      );
      return { outcome: 'completed' };
    },
  });

  logger.info('[analytics-server-event-subscribers] registered durable payment/workflow analytics consumers');
}

export function __resetAnalyticsServerEventSubscribersForTest(): void {
  registered = false;
}
