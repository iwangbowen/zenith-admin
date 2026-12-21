import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { createStableJsonSerializer, stableStringify, type SubjectRef } from '@zenith/shared/core';
import type { DbTransaction } from '../../db/types';
import { eventOutbox, eventConsumerDeliveries } from '../../db/schema/event-outbox';
import { exactTenantCondition } from '../tenant';
import { currentCorrelationId, currentParentRef } from '../context';
import { matchingEventConsumers } from './registry';
import { rememberEventPickup } from './publication';
import { currentPersistedOtelContext, withAsyncSpan } from '../telemetry-context';

export interface PublishEventInput {
  domain: string; eventType: string; tenantId: number | null;
  businessKey: string; orderingKey: string; subjectRefs: readonly SubjectRef[];
  payload: Record<string, unknown>; scope?: Record<string, unknown>; occurredAt?: Date; eventId?: string;
}

function prepared(input: PublishEventInput, stringify = stableStringify) {
  if (input.tenantId === undefined || !input.domain || !input.eventType || !input.businessKey || !input.orderingKey || !input.subjectRefs.length) {
    throw new Error('Event requires explicit tenant, type, business key, ordering key and subjects');
  }
  const signature = stringify({ payload: input.payload, scope: input.scope ?? {}, subjects: input.subjectRefs, orderingKey: input.orderingKey });
  if (Buffer.byteLength(signature) > 262144) throw new Error('Event snapshot exceeds 256 KiB');
  return { ...input, scope: input.scope ?? {}, eventId: input.eventId ?? randomUUID(),
    payloadHash: createHash('sha256').update(signature).digest('hex'), correlationId: currentCorrelationId(),
    parentRef: currentParentRef(), ...currentPersistedOtelContext() };
}

const streamKey = ({ tenantId, domain, orderingKey }: PublishEventInput) => `${tenantId ?? 'platform'}:${domain}:${orderingKey}`;

function deliveries(input: PublishEventInput, id: number) {
  return matchingEventConsumers(input).map((consumer) => ({
    eventId: id, consumerKey: consumer.key, orderingKey: input.orderingKey,
    after: [...consumer.after ?? []], lane: consumer.lane ?? 'business', runAt: sql`clock_timestamp()`,
  }));
}

/** A freshly generated fact has the same UUID for eventId and businessKey. Stable replays use publishEventInTx. */
export async function publishNewStreamEventsInTx(tx: DbTransaction, input: readonly PublishEventInput[]) {
  if (!input.length) return;
  const first = input[0];
  if (input.some((event) => event.tenantId !== first.tenantId || event.domain !== first.domain
    || event.orderingKey !== first.orderingKey || !event.eventId || event.businessKey !== event.eventId)) {
    throw new Error('Workflow batch requires new identities in one event stream');
  }
  const stringify = createStableJsonSerializer();
  const rows = input.map((event) => prepared(event, stringify));
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${streamKey(first)}, 0))`);
  // VALUES assigns identity keys in input order under the stream lock. Associate RETURNING rows by UUID.
  for (let offset = 0; offset < rows.length; offset += 256) {
    const batch = rows.slice(offset, offset + 256);
    const inserted = await tx.insert(eventOutbox).values(batch).returning({ id: eventOutbox.id, eventId: eventOutbox.eventId });
    const ids = new Map(inserted.map((row) => [row.eventId, row.id]));
    const work = batch.flatMap((row) => deliveries(row, ids.get(row.eventId)!));
    for (let index = 0; index < work.length; index += 256) {
      await tx.insert(eventConsumerDeliveries).values(work.slice(index, index + 256));
    }
  }
  rememberEventPickup(tx);
}

/** Caller must own the source aggregate lock and await this write before committing. */
export async function publishEventInTx(tx: DbTransaction, input: PublishEventInput) {
  return withAsyncSpan('zenith.domain_event.publish', async () => {
    const row = prepared(input);
    // Identity values are allocated before commit, so they cannot establish ordering on their own.
    // Serialize publishers for the same business stream before allocating the event id; the xact lock
    // is released only after commit/rollback, making id order match commit order for that stream.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${streamKey(input)}, 0))`);
    const [inserted] = await tx.insert(eventOutbox).values(row).onConflictDoNothing().returning();
    if (!inserted) {
      const [existing] = await tx.select().from(eventOutbox).where(and(
        exactTenantCondition(eventOutbox.tenantId, input.tenantId), eq(eventOutbox.eventType, input.eventType), eq(eventOutbox.businessKey, input.businessKey),
      )).limit(1);
      if (!existing || existing.payloadHash !== row.payloadHash) throw new Error('Event business key conflicts with a different fact');
      return existing;
    }
    const work = deliveries(input, inserted.id);
    if (work.length) await tx.insert(eventConsumerDeliveries).values(work);
    rememberEventPickup(tx);
    return inserted;
  }, {
    'zenith.async.kind': 'domain_event_publish',
    'zenith.event.domain': input.domain,
    'zenith.event.type': input.eventType,
    'zenith.event.transactional': true,
  });
}
