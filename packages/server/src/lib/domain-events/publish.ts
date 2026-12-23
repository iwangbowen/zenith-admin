import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { createStableJsonSerializer, isPlainObject, stableStringify, type SubjectRef } from '@zenith/shared/core';
import type { DbTransaction } from '../../db/types';
import { transactionStatement } from '../../db/transaction-statement';
import { eventOutbox, eventConsumerDeliveries } from '../../db/schema/event-outbox';
import { exactTenantCondition } from '../tenant';
import { currentCorrelationId, currentParentRef } from '../context';
import { matchingEventConsumers } from './registry';
import { rememberEventPickup } from './publication';
import { currentPersistedOtelContext, withAsyncSpan } from '../telemetry-context';

export interface PublishEventInput {
  domain: string;
  eventType: string;
  tenantId: number | null;
  businessKey: string;
  orderingKey: string;
  subjectRefs: readonly SubjectRef[];
  payload: Record<string, unknown>;
  scope?: Record<string, unknown>;
  occurredAt?: Date;
  eventId?: string;
}

function prepared(input: PublishEventInput, stringify = stableStringify) {
  if (
    input.tenantId === undefined ||
    !input.domain ||
    !input.eventType ||
    !input.businessKey ||
    !input.orderingKey ||
    !input.subjectRefs.length
  ) {
    throw new Error('Event requires explicit tenant, type, business key, ordering key and subjects');
  }
  const signature = stringify({
    payload: input.payload,
    scope: input.scope ?? {},
    subjects: input.subjectRefs,
    orderingKey: input.orderingKey,
  });
  if (Buffer.byteLength(signature) > 262144) throw new Error('Event snapshot exceeds 256 KiB');
  return {
    ...input,
    scope: input.scope ?? {},
    eventId: input.eventId ?? randomUUID(),
    payloadHash: createHash('sha256').update(signature).digest('hex'),
    correlationId: currentCorrelationId(),
    parentRef: currentParentRef(),
    ...currentPersistedOtelContext(),
  };
}

const streamKey = ({ tenantId, domain, orderingKey }: PublishEventInput) =>
  `${tenantId ?? 'platform'}:${domain}:${orderingKey}`;
const lockStream = transactionStatement`select pg_advisory_xact_lock(hashtextextended(${'key'}, 0))`;

function deliveries(input: PublishEventInput, id: number) {
  return matchingEventConsumers(input).map((consumer) => ({
    eventId: id,
    consumerKey: consumer.key,
    orderingKey: input.orderingKey,
    after: [...(consumer.after ?? [])],
    lane: consumer.lane ?? 'business',
    runAt: sql`clock_timestamp()`,
  }));
}

const insertStreamBatch = transactionStatement`with locked as materialized (
      select pg_advisory_xact_lock(hashtextextended(${'key'}, 0))
    ), batch as (select ${'payload'}::jsonb as data), source as materialized (
      select r.*, case when r.snapshot_key is null then r.payload
        else r.payload || jsonb_build_object(r.snapshot_key, batch.data -> 'snapshots' -> r.snapshot_index) end as full_payload
      from locked cross join batch cross join lateral jsonb_to_recordset(batch.data -> 'facts') as r(
        ordinal integer, event_id uuid, domain text, event_type text, tenant_id integer,
        business_key text, ordering_key text, subject_refs jsonb, scope jsonb, payload jsonb, payload_hash text,
        occurred_at timestamptz, correlation_id text, parent_ref text, trace_parent text, trace_state text, consumers jsonb,
        snapshot_key text, snapshot_index integer
      )
    ), facts as (
      insert into event_outbox (event_id,domain,event_type,tenant_id,business_key,ordering_key,subject_refs,scope,
        payload,payload_hash,occurred_at,correlation_id,parent_ref,trace_parent,trace_state)
      select event_id,domain,event_type,tenant_id,business_key,ordering_key,subject_refs,scope,
        full_payload,payload_hash,coalesce(occurred_at,now()),correlation_id,parent_ref,trace_parent,trace_state
        from source order by ordinal
      returning id,event_id,ordering_key
    )
    insert into event_consumer_deliveries(event_id,consumer_key,ordering_key,"after",lane,run_at)
    select facts.id,target.key,facts.ordering_key,target.prereqs,target.lane,clock_timestamp()
      from facts join source on source.event_id=facts.event_id
      cross join lateral jsonb_to_recordset(source.consumers) as target(key text, prereqs jsonb, lane text)`;

function streamBatchPayload(rows: readonly ReturnType<typeof prepared>[]) {
  const snapshots: Record<string, unknown>[] = [];
  const snapshotIndex = new Map<object, number>();
  const facts = rows.map((row, ordinal) => {
    // Start and completion facts frequently share the same immutable task or instance DTO.
    // Store the original payload for each event, while binding each shared snapshot only once.
    const key = 'instance' in row.payload ? 'instance' : 'task';
    const snapshot = row.payload[key];
    let payload = row.payload;
    let reference: number | undefined;
    if (isPlainObject(snapshot)) {
      reference = snapshotIndex.get(snapshot);
      if (reference === undefined) {
        reference = snapshots.push(snapshot) - 1;
        snapshotIndex.set(snapshot, reference);
      }
      payload = { ...payload };
      delete payload[key];
    }
    return {
      ordinal,
      event_id: row.eventId,
      domain: row.domain,
      event_type: row.eventType,
      tenant_id: row.tenantId,
      business_key: row.businessKey,
      ordering_key: row.orderingKey,
      subject_refs: row.subjectRefs,
      scope: row.scope,
      payload,
      payload_hash: row.payloadHash,
      occurred_at: row.occurredAt,
      correlation_id: row.correlationId,
      parent_ref: row.parentRef,
      trace_parent: row.traceParent,
      trace_state: row.traceState,
      snapshot_key: reference === undefined ? undefined : key,
      snapshot_index: reference,
      consumers: matchingEventConsumers(row).map((consumer) => ({
        key: consumer.key,
        prereqs: consumer.after ?? [],
        lane: consumer.lane ?? 'business',
      })),
    };
  });
  return JSON.stringify({ snapshots, facts });
}

/** A freshly generated fact has the same UUID for eventId and businessKey. Stable replays use publishEventInTx. */
export async function publishNewStreamEventsInTx(tx: DbTransaction, input: readonly PublishEventInput[]) {
  if (!input.length) return;
  const first = input[0];
  if (
    input.some(
      (event) =>
        event.tenantId !== first.tenantId ||
        event.domain !== first.domain ||
        event.orderingKey !== first.orderingKey ||
        !event.eventId ||
        event.businessKey !== event.eventId,
    )
  ) {
    throw new Error('Workflow batch requires new identities in one event stream');
  }
  const stringify = createStableJsonSerializer();
  const rows = input.map((event) => prepared(event, stringify));
  const key = streamKey(first);
  for (let offset = 0; offset < rows.length; offset += 256) {
    // The lock precedes identity allocation. This path inserts fresh UUIDs and never reads an earlier writer's facts.
    await insertStreamBatch(tx, { key, payload: streamBatchPayload(rows.slice(offset, offset + 256)) });
  }
  rememberEventPickup(tx, 'batch');
}

/** Caller must own the source aggregate lock and await this write before committing. */
export async function publishEventInTx(tx: DbTransaction, input: PublishEventInput) {
  return withAsyncSpan(
    'zenith.domain_event.publish',
    async () => {
      const row = prepared(input);
      // Identity values are allocated before commit, so they cannot establish ordering on their own.
      // Serialize publishers for the same business stream before allocating the event id; the xact lock
      // is released only after commit/rollback, making id order match commit order for that stream.
      await lockStream(tx, { key: streamKey(input) });
      const [inserted] = await tx.insert(eventOutbox).values(row).onConflictDoNothing().returning();
      if (!inserted) {
        const [existing] = await tx
          .select()
          .from(eventOutbox)
          .where(
            and(
              exactTenantCondition(eventOutbox.tenantId, input.tenantId),
              eq(eventOutbox.eventType, input.eventType),
              eq(eventOutbox.businessKey, input.businessKey),
            ),
          )
          .limit(1);
        if (!existing || existing.payloadHash !== row.payloadHash)
          throw new Error('Event business key conflicts with a different fact');
        return existing;
      }
      const work = deliveries(input, inserted.id);
      if (work.length) await tx.insert(eventConsumerDeliveries).values(work);
      rememberEventPickup(tx);
      return inserted;
    },
    {
      'zenith.async.kind': 'domain_event_publish',
      'zenith.event.domain': input.domain,
      'zenith.event.type': input.eventType,
      'zenith.event.transactional': true,
    },
  );
}
