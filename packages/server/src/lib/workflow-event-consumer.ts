import type {
  WorkflowEvent,
  WorkflowEventType,
  WorkflowInstanceEventPayload,
  WorkflowNodeEventPayload,
  WorkflowTaskEventPayload,
} from '@zenith/shared/workflow';
import { isPlainObject } from '@zenith/shared/core';
import type { DbTransaction } from '../db/types';
import type { OutboxEventRow } from '../db/schema/event-outbox';
import { registerEventConsumer, PermanentEventError, type ConsumerResult } from './domain-events/registry';
import { formatDateTime } from './datetime';

type EventFor<T extends WorkflowEventType> = T extends `instance.${string}`
  ? WorkflowInstanceEventPayload
  : T extends `node.${string}`
    ? WorkflowNodeEventPayload
    : WorkflowTaskEventPayload;
type Handler<T extends WorkflowEventType> = (
  tx: DbTransaction,
  event: EventFor<T>,
  fact: OutboxEventRow,
) => Promise<ConsumerResult | void>;
type AnyHandler = (tx: DbTransaction, event: WorkflowEvent, fact: OutboxEventRow) => Promise<ConsumerResult | void>;
type SkipPublication<T extends WorkflowEventType> = (event: EventFor<T>, scope: OutboxEventRow['scope']) => boolean;
type BatchHandler<T extends WorkflowEventType> = (
  tx: DbTransaction,
  facts: readonly {
    event: EventFor<T>;
    fact: OutboxEventRow;
  }[],
) => Promise<readonly ConsumerResult[]>;
type Registration = { handle: AnyHandler; skipPublication?: SkipPublication<WorkflowEventType> };
const registrations = new Map<string, Map<WorkflowEventType, Registration>>();
/** A logical consumer shares ordering across its event types; handlers only prepare local effects. */
export function registerWorkflowEventConsumer<T extends WorkflowEventType>(
  key: string,
  types: readonly T[],
  handle: Handler<T>,
  options: {
    bizType?: string;
    lane?: 'business' | 'analytics';
    after?: readonly string[];
    skipPublication?: SkipPublication<T>;
    handleBatch?: BatchHandler<T>;
  } = {},
): void {
  const existing = registrations.get(key);
  const handlers = existing ?? new Map<WorkflowEventType, Registration>();
  for (const type of types)
    handlers.set(type, {
      handle: handle as unknown as AnyHandler,
      skipPublication: options.skipPublication as SkipPublication<WorkflowEventType> | undefined,
    });
  if (existing) return;
  registrations.set(key, handlers);
  const decode = (fact: OutboxEventRow) => {
    const type = fact.payload.type as WorkflowEventType;
    const handler = handlers.get(type)?.handle;
    if (
      fact.schemaVersion !== 1 ||
      typeof fact.payload.instanceId !== 'number' ||
      !handler ||
      fact.eventType !== `workflow.${type}`
    ) {
      throw new PermanentEventError('Invalid workflow event snapshot');
    }
    const event = {
      ...fact.payload,
      eventId: fact.eventId,
      occurredAt: formatDateTime(fact.occurredAt),
    } as WorkflowEvent;
    return { handler, event };
  };
  registerEventConsumer({
    key,
    domain: 'workflow',
    lane: options.lane,
    after: options.after,
    matches: (event) =>
      event.domain === 'workflow' &&
      handlers.has(event.eventType.slice('workflow.'.length) as WorkflowEventType) &&
      event.eventType.startsWith('workflow.') &&
      (!options.bizType ||
        (isPlainObject(event.payload.instance) && event.payload.instance.bizType === options.bizType)),
    skipPublication: (event) => {
      const type = event.payload.type as WorkflowEventType;
      return (
        handlers.get(type)?.skipPublication?.(event.payload as unknown as WorkflowEvent, event.scope ?? {}) ?? false
      );
    },
    handle: async (tx, fact) => {
      const { handler, event } = decode(fact);
      return (await handler(tx, event, fact)) ?? { outcome: 'completed' };
    },
    ...(options.handleBatch
      ? {
          handleBatch: (tx, batch) =>
            options.handleBatch!(
              tx,
              batch.map(({ event: fact }) => ({ event: decode(fact).event as EventFor<T>, fact })),
            ),
        }
      : {}),
  });
}
export function getWorkflowEventConsumerIntrospection() {
  const counts = new Map<WorkflowEventType, number>();
  for (const handlers of registrations.values())
    for (const type of handlers.keys()) counts.set(type, (counts.get(type) ?? 0) + 1);
  return {
    totalListenerCount: registrations.size,
    listeners: [...counts].map(([eventType, listenerCount]) => ({ eventType, listenerCount })),
  };
}
