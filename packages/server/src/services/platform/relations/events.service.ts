import type { DbTransaction } from '../../../db/types';
import { currentUserOrNull } from '../../../lib/context';
import { domainEventSubjects, domainEvents, entityWatchEvents } from '../../../db/schema';
import { normalizeAuditSubjects, type AuditSubjectRef } from '../../../lib/audit-subject';
import { isCanonicalEntityType, isWatchableDomainEvent, parseDomainEventSummary, type DomainEventPayload, type DomainEventType } from '@zenith/shared/platform';
import { entityRefSchema, type EntityRef } from '@zenith/shared/core';
import { and, eq, sql } from 'drizzle-orm';
import { exactTenantCondition } from '../../../lib/tenant';

export interface RecordDomainEventInput<K extends DomainEventType = DomainEventType> {
  readonly eventType: K;
  readonly payload: DomainEventPayload<K>;
  readonly subjects: readonly AuditSubjectRef[];
  readonly actor?: EntityRef;
  readonly source: EntityRef;
  readonly correlationId?: string | null;
  readonly parentRef?: string | null;
  readonly dedupeKey?: string | null;
  /** Exact business ownership, including explicit null for a platform object. */
  readonly tenantId: number | null;
}

function prepareDomainEvent<K extends DomainEventType>(input: RecordDomainEventInput<K>) {
  const subjects = normalizeAuditSubjects(input.subjects);
  if (subjects.length === 0) throw new Error('Domain event requires at least one subject');
  if (subjects.some((subject) => !isCanonicalEntityType(subject.type))) throw new Error('Domain event has an unregistered subject type');
  if (input.tenantId === undefined) throw new Error('Domain event requires an explicit business tenant');
  const payload = parseDomainEventSummary(input.eventType, input.payload);
  const principal = currentUserOrNull();
  const actor = input.actor ? entityRefSchema.parse(input.actor) : principal ? { type: 'identity.user', key: String(principal.userId) } : null;
  const source = entityRefSchema.parse(input.source);
  if (!isCanonicalEntityType(source.type)) throw new Error('Domain event has an unregistered source type');
  const values = {
    tenantId: input.tenantId,
    eventType: input.eventType,
    payload,
    occurredAt: sql`clock_timestamp()`,
    actorType: actor?.type ?? null,
    actorKey: actor?.key ?? null,
    sourceType: source.type,
    sourceKey: source.key,
    correlationId: input.correlationId ?? null,
    parentRef: input.parentRef ?? null,
    dedupeKey: input.dedupeKey ?? null,
  };
  return { values, subjects, source, payload };
}

function subjectValues(eventId: number, tenantId: number | null, subjects: readonly AuditSubjectRef[]) {
  return subjects.map((subject) => ({ eventId, tenantId, entityType: subject.type, entityKey: subject.key, role: subject.role }));
}

/** The workflows that generate these dedupe keys commit their new instance and events together. */
export async function recordNewDomainEvents(tx: DbTransaction, input: readonly RecordDomainEventInput[]): Promise<void> {
  for (let offset = 0; offset < input.length; offset += 256) {
    await insertDomainEventBatch(tx, input.slice(offset, offset + 256));
  }
}

async function insertDomainEventBatch(tx: DbTransaction, input: readonly RecordDomainEventInput[]): Promise<void> {
  if (!input.length) return;
  const rows = input.map(prepareDomainEvent);
  if (rows.some(({ values }) => !values.dedupeKey)) throw new Error('Batch timeline events require dedupe keys');
  const facts = await tx.insert(domainEvents).values(rows.map(({ values }) => values))
    .returning({ id: domainEvents.id, dedupeKey: domainEvents.dedupeKey });
  const ids = new Map(facts.map((fact) => [fact.dedupeKey, fact.id]));
  await tx.insert(domainEventSubjects).values(rows.flatMap(({ values, subjects }) => subjectValues(ids.get(values.dedupeKey)!, values.tenantId, subjects)));
  const watches = rows.filter(({ values }) => isWatchableDomainEvent(values.eventType))
    .map(({ values }) => ({ eventId: ids.get(values.dedupeKey)! }));
  if (watches.length) await tx.insert(entityWatchEvents).values(watches).onConflictDoNothing();
}

/** Domain event and subjects must commit with the caller's business write. */
export async function recordDomainEvent<K extends DomainEventType>(tx: DbTransaction, input: RecordDomainEventInput<K>): Promise<number> {
  const { values, subjects, source, payload } = prepareDomainEvent(input);
  const [event] = await tx.insert(domainEvents).values(values).onConflictDoNothing().returning({ id: domainEvents.id });
  if (!event) {
    if (!input.dedupeKey) throw new Error('Domain event insert failed');
    const [existing] = await tx.select().from(domainEvents).where(and(
      exactTenantCondition(domainEvents.tenantId, input.tenantId),
      eq(domainEvents.dedupeKey, input.dedupeKey),
    )).limit(1);
    if (!existing || existing.eventType !== input.eventType || existing.sourceType !== source.type
      || existing.sourceKey !== source.key || JSON.stringify(parseDomainEventSummary(input.eventType, existing.payload)) !== JSON.stringify(payload)) {
      throw new Error('Domain event dedupe key conflicts with a different business fact');
    }
    const attached = await tx.select({ type: domainEventSubjects.entityType, key: domainEventSubjects.entityKey, role: domainEventSubjects.role })
      .from(domainEventSubjects).where(and(eq(domainEventSubjects.eventId, existing.id), exactTenantCondition(domainEventSubjects.tenantId, input.tenantId)));
    const signature = (refs: readonly AuditSubjectRef[]) => normalizeAuditSubjects(refs).map((ref) => JSON.stringify(ref)).sort().join('\n');
    if (signature(attached) !== signature(subjects)) throw new Error('Domain event dedupe key conflicts with different subjects');
    if (isWatchableDomainEvent(input.eventType)) await tx.insert(entityWatchEvents).values({ eventId: existing.id }).onConflictDoNothing();
    return existing.id;
  }
  await tx.insert(domainEventSubjects).values(subjectValues(event.id, input.tenantId, subjects));
  if (isWatchableDomainEvent(input.eventType)) await tx.insert(entityWatchEvents).values({ eventId: event.id }).onConflictDoNothing();
  return event.id;
}
