/** Workflow event publisher. Business writes and consumer receipts share the caller's transaction. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { WorkflowEvent, WorkflowNodeConfig } from '@zenith/shared/workflow';
import { getDomainEventDefinition, type DomainEventType } from '@zenith/shared/platform';
import type { SubjectRef } from '@zenith/shared/core';
import type { DbTransaction } from '../db/types';
import { workflowInstances } from '../db/schema';
import { currentCorrelationId } from './context';
import { encryptField } from './encryption';
import { formatDateTime, parseDateTimeInput } from './datetime';
import { publishEventInTx, publishNewStreamEventsInTx } from './domain-events';
import {
  recordDomainEventViaPort as recordDomainEvent,
  recordNewDomainEventsViaPort,
  type RecordDomainEventInput,
} from './ports/domain-event-port';
export type WorkflowEventInput<E extends WorkflowEvent = WorkflowEvent> = E extends WorkflowEvent
  ? Omit<E, 'eventId' | 'occurredAt'> & { eventId?: string; occurredAt?: string }
  : never;

function build(event: WorkflowEventInput): WorkflowEvent {
  return {
    ...event,
    eventId: event.eventId ?? randomUUID(),
    occurredAt: event.occurredAt ?? formatDateTime(new Date()),
  } as WorkflowEvent;
}
type EventInstance = Pick<typeof workflowInstances.$inferSelect, 'title' | 'serialNo' | 'definitionSnapshot'>;

function prepareWorkflowFact(
  full: WorkflowEvent,
  instance: EventInstance | undefined,
  nodes?: Map<string, WorkflowNodeConfig>,
) {
  if (full.tenantId === undefined) throw new Error('Workflow event requires its business tenant');
  const { eventId, occurredAt, ...payload } = full;
  const source = { type: 'workflow.instance', key: String(full.instanceId) };
  const subjects: SubjectRef[] = [{ ...source, role: 'primary' }];
  if ('task' in full) subjects.push({ type: 'workflow.task', key: String(full.task.id), role: 'related' });
  const nodeKey = 'task' in full ? full.task.nodeKey : 'nodeKey' in full ? full.nodeKey : null;
  const settings = instance?.definitionSnapshot?.flowData?.settings;
  const node =
    nodeKey === null
      ? undefined
      : nodes
        ? nodes.get(nodeKey)
        : instance?.definitionSnapshot?.flowData?.nodes.find((entry) => entry.data.key === nodeKey)?.data;
  const fact = {
    domain: 'workflow',
    eventType: `workflow.${full.type}`,
    tenantId: full.tenantId ?? null,
    businessKey: eventId,
    orderingKey: `workflow:${full.instanceId}`,
    subjectRefs: subjects,
    eventId,
    occurredAt: parseDateTimeInput(occurredAt) ?? new Date(),
    payload,
    scope: {
      label: instance?.serialNo
        ? `${instance.title}（${instance.serialNo}）`
        : (instance?.title ?? `#${full.instanceId}`),
      notifyChannels: settings?.notifyChannels ?? null,
      notifyInitiator: settings?.notifyInitiator !== false,
      nodeListeners: (node?.nodeListeners ?? []).map(({ headers, ...listener }) => ({
        ...listener,
        headersEncrypted: headers ? encryptField(JSON.stringify(headers)) : null,
      })),
    },
  };
  const factType = 'task' in full ? 'workflow.task.changed' : `workflow.${full.type}`;
  const timeline: RecordDomainEventInput | undefined = getDomainEventDefinition(factType)
    ? {
        eventType: factType as DomainEventType,
        payload:
          'task' in full
            ? { action: full.type, status: full.task.status }
            : { instanceId: full.instanceId, status: 'instance' in full ? full.instance.status : '' },
        subjects,
        tenantId: fact.tenantId,
        source,
        actor: full.actor ? { type: 'identity.user', key: String(full.actor.userId) } : undefined,
        correlationId: currentCorrelationId() ?? eventId,
        dedupeKey: `workflow:${eventId}`,
      }
    : undefined;
  return { fact, timeline };
}

async function emitInTx(event: WorkflowEventInput, tx: DbTransaction): Promise<WorkflowEvent> {
  if (event.tenantId === undefined) throw new Error('Workflow event requires its business tenant');
  const full = build(event);
  const [instance] = await tx
    .select({
      title: workflowInstances.title,
      serialNo: workflowInstances.serialNo,
      definitionSnapshot: workflowInstances.definitionSnapshot,
    })
    .from(workflowInstances)
    .where(eq(workflowInstances.id, full.instanceId))
    .limit(1);
  const { fact, timeline } = prepareWorkflowFact(full, instance);
  const stored = await publishEventInTx(tx, fact);
  if (timeline)
    await recordDomainEvent(tx, {
      ...timeline,
      correlationId: currentCorrelationId() ?? stored.eventId,
      dedupeKey: `workflow:${stored.eventId}`,
    });
  return { ...full, eventId: stored.eventId, occurredAt: formatDateTime(stored.occurredAt) };
}

async function emitNewInTx(events: readonly WorkflowEventInput[], instance: EventInstance, tx: DbTransaction) {
  const nodes = new Map(instance.definitionSnapshot?.flowData?.nodes.map(({ data }) => [data.key, data]));
  const batch = events.map((event) => prepareWorkflowFact(build(event), instance, nodes));
  await publishNewStreamEventsInTx(
    tx,
    batch.map(({ fact }) => fact),
  );
  await recordNewDomainEventsViaPort(
    tx,
    batch.flatMap(({ timeline }) => (timeline ? [timeline] : [])),
  );
}
export const workflowEventBus = { build, emitInTx, emitNewInTx };
export { getWorkflowEventConsumerIntrospection as getWorkflowEventBusIntrospection } from './workflow-event-consumer';
