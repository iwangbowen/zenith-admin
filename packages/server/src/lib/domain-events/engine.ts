import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../../db';
import { eventConsumerAttempts, eventConsumerDeliveries as deliveries, eventOutbox, type ConsumerDeliveryRow } from '../../db/schema/event-outbox';
import type { DbTransaction } from '../../db/types';
import { flushTransactionEffects } from '../transaction-effects';
import logger from '../logger';
import { runWithCorrelationId, runWithParentRef } from '../context';
import { runWithPersistedOtelContext, withAsyncSpan } from '../telemetry-context';
import { EventLeaseLostError, getEventConsumer, PermanentEventError, type ClaimedFact, type ConsumerResult } from './registry';
import { captureException } from '../error-tracking/reporter';
import { runInEventConsumer, runWithEventBatchReads } from './context';

const now = sql`clock_timestamp()`;
// Consumers only perform local transactional work; long-running/external work must be handed off.
// Five minutes covers bounded multi-step settlements while still recovering a crashed process promptly.
const leaseMs = 5 * 60_000;
const clearLease = { leaseToken: null, leaseUntil: null };
export type ClaimedDelivery = Pick<ConsumerDeliveryRow, 'id' | 'eventId' | 'consumerKey' | 'attempts' | 'maxAttempts' | 'generation'> & { leaseToken: string };

function owned(delivery: ClaimedDelivery) {
  return and(eq(deliveries.id, delivery.id), eq(deliveries.status, 'running'),
    eq(deliveries.generation, delivery.generation), eq(deliveries.leaseToken, delivery.leaseToken), gt(deliveries.leaseUntil, now));
}

function runHandler(tx: DbTransaction, { event, receipt }: ClaimedFact) {
  const consumer = getEventConsumer(receipt.consumerKey);
  const parentRef = `event:${event.eventId.replaceAll('-', '').slice(0, 25)}`;
  return runWithPersistedOtelContext(event, () => runWithCorrelationId(event.correlationId ?? event.eventId, () =>
    runWithParentRef(parentRef, () => withAsyncSpan('zenith.domain_event.consume', () =>
      runInEventConsumer(receipt.consumerKey, () => consumer.handle(tx, event, receipt)), {
        'zenith.async.kind': 'domain_event_consumer',
        'zenith.event.consumer': receipt.consumerKey,
        'zenith.event.lane': receipt.lane,
        'zenith.event.attempt': receipt.attempts,
      }))));
}

async function setConsumerTimeouts(tx: DbTransaction) {
  await tx.execute(sql`select set_config('statement_timeout','15s',true), set_config('lock_timeout','5s',true)`);
}

type Confirmation = Pick<ConsumerDeliveryRow, 'id' | 'generation' | 'leaseToken'> & { result: ConsumerResult };

async function confirmConsumerBatch(tx: DbTransaction, confirmations: readonly Confirmation[]) {
  const payload = JSON.stringify(confirmations.map(row => ({
    id: row.id, generation: row.generation, lease: row.leaseToken,
    status: row.result.outcome === 'skipped' ? 'skipped' : 'succeeded', result: row.result,
  })));
  const [totals] = await tx.execute<{ deliveries: number; attempts: number }>(sql`
    with results as (
      select * from jsonb_to_recordset(${payload}::jsonb)
        as batch(id integer,generation integer,lease uuid,status text,result jsonb)
    ), confirmed as (
      update event_consumer_deliveries d set status=r.status,result=r.result,finished_at=clock_timestamp(),
        last_error=null,lease_token=null,lease_until=null
      from results r where d.id=r.id and d.status='running' and d.generation=r.generation
        and d.lease_token=r.lease and d.lease_until > clock_timestamp()
      returning d.id,d.generation,d.status
    ), attempts as (
      update event_consumer_attempts a set status=c.status,finished_at=clock_timestamp()
      from confirmed c join results r on r.id=c.id
      where a.delivery_id=c.id and a.generation=c.generation and a.status='running' and a.lease_token=r.lease
      returning a.id
    )
    select (select count(*)::int from confirmed) deliveries, (select count(*)::int from attempts) attempts
  `);
  if (totals?.deliveries !== confirmations.length || totals.attempts !== confirmations.length) throw new EventLeaseLostError();
}

/** The scheduler claims bounded independent receipts. A failed batch is rolled back before isolated retries. */
export async function executeEventConsumerBatch(batch: readonly ClaimedDelivery[]): Promise<void> {
  const workflow = batch.filter(row => row.consumerKey.startsWith('workflow.'));
  const singles = batch.filter(row => !row.consumerKey.startsWith('workflow.'));
  if (workflow.length <= 1) {
    for (const row of batch) await executeEventConsumer(row);
    return;
  }
  for (const row of singles) await executeEventConsumer(row);
  let committed: DbTransaction | undefined;
  try {
    await db.transaction(tx => runWithEventBatchReads(async () => {
      await setConsumerTimeouts(tx);
      const receiptById = new Map(workflow.map(row => [row.id, row]));
      const facts: ClaimedFact[] = await tx.select({ event: eventOutbox, receipt: deliveries })
        .from(deliveries).innerJoin(eventOutbox, eq(deliveries.eventId, eventOutbox.id))
        .where(and(inArray(deliveries.id, workflow.map(row => row.id)), eq(deliveries.status, 'running'), gt(deliveries.leaseUntil, now)))
        .orderBy(asc(deliveries.id)).for('update', { of: deliveries });
      if (facts.length !== workflow.length || facts.some(({ receipt }) => {
        const claimed = receiptById.get(receipt.id);
        return claimed?.generation !== receipt.generation || claimed.leaseToken !== receipt.leaseToken;
      })) throw new EventLeaseLostError();
      const confirmations: Confirmation[] = [];
      const groups = new Map<string, ClaimedFact[]>();
      for (const fact of facts) {
        const group = groups.get(fact.receipt.consumerKey) ?? [];
        group.push(fact);
        groups.set(fact.receipt.consumerKey, group);
      }
      for (const [key, group] of groups) {
        const handler = getEventConsumer(key).handleBatch;
        if (handler && group.length > 1) {
          const results = await runInEventConsumer(key, () => handler(tx, group));
          if (results.length !== group.length) throw new Error('Consumer batch returned an invalid result count');
          confirmations.push(...group.map((fact, index) => ({ ...fact.receipt, result: results[index] })));
        } else {
          for (const fact of group) confirmations.push({ ...fact.receipt, result: await runHandler(tx, fact) });
        }
      }
      await confirmConsumerBatch(tx, confirmations);
      committed = tx;
    }));
  } catch (error) {
    logger.debug('[domain-events] batch rolled back; executing receipts independently', { error, size: workflow.length });
    for (const row of workflow) await executeEventConsumer(row);
    return;
  }
  if (committed) await flushTransactionEffects(committed);
}

type EventLane = 'business' | 'analytics';
const nextReconcile: Record<EventLane, number> = { business: 0, analytics: 0 };

async function recoverExpiredConsumers(lane: EventLane): Promise<void> {
  await db.execute(sql`with recovered as (
    update event_consumer_deliveries
    set status = case when attempts >= max_attempts then 'dead' else 'retrying' end,
      last_error = 'Consumer lease expired before confirmation',
      run_at = clock_timestamp() + interval '1 second', lease_token = null, lease_until = null
    where id in (
      select id from event_consumer_deliveries where lane = ${lane} and status = 'running'
        and lease_until <= statement_timestamp() order by lease_until,id limit 100 for update skip locked
    ) returning id,generation
  )
  update event_consumer_attempts as attempt
  set status='failed', finished_at=clock_timestamp(), error='Consumer lease expired before confirmation'
  from recovered where attempt.delivery_id=recovered.id and attempt.generation=recovered.generation
    and attempt.status='running'`);
}

export async function claimEventConsumers(available: number, lane: EventLane = 'business'): Promise<ClaimedDelivery[]> {
  if (available <= 0) return [];
  if (performance.now() >= nextReconcile[lane]) {
    nextReconcile[lane] = performance.now() + 2000;
    await recoverExpiredConsumers(lane);
  }
  return db.execute<ClaimedDelivery>(sql`with ready as (
      select d.id from event_consumer_deliveries d
      where d.lane = ${lane} and d.status in ('pending','retrying') and d.run_at <= statement_timestamp() and d.attempts < d.max_attempts
      and not exists (select 1 from event_consumer_deliveries older
        where older.consumer_key = d.consumer_key and older.ordering_key = d.ordering_key and older.event_id < d.event_id
        and older.status not in ('succeeded','skipped'))
      and not exists (select 1 from jsonb_array_elements_text(d.after) dependency(key)
        where not exists (select 1 from event_consumer_deliveries prerequisite
          where prerequisite.event_id = d.event_id and prerequisite.consumer_key = dependency.key
          and prerequisite.status in ('succeeded','skipped')))
      order by d.run_at,d.id limit ${Math.min(available, 32)} for update of d skip locked
    ), claimed as (
      update event_consumer_deliveries d set status='running', attempts=d.attempts+1, generation=d.generation+1,
        lease_token=gen_random_uuid(), lease_until=clock_timestamp() + ${leaseMs}::integer * interval '1 millisecond'
      from ready where d.id=ready.id
      returning d.id,d.event_id,d.consumer_key,d.attempts,d.max_attempts,d.generation,d.lease_token,d.run_at
    ), started as (
      insert into event_consumer_attempts (delivery_id,generation,attempt,lease_token)
      select id,generation,attempts,lease_token from claimed
      returning delivery_id
    )
    select c.id,c.event_id as "eventId",c.consumer_key as "consumerKey",c.attempts,
      c.max_attempts as "maxAttempts",c.generation,c.lease_token as "leaseToken"
    from claimed c join started s on s.delivery_id=c.id order by c.run_at,c.id`);
}

/** A failed lease confirmation rolls back the effect as well as the receipt. */
export async function executeEventConsumer(delivery: ClaimedDelivery): Promise<void> {
  let committed: DbTransaction | undefined;
  try {
    await db.transaction(async (tx) => {
      await setConsumerTimeouts(tx);
      const [current] = await tx.select().from(deliveries).where(owned(delivery)).for('update');
      if (!current) throw new EventLeaseLostError();
      const [event] = await tx.select().from(eventOutbox).where(eq(eventOutbox.id, current.eventId));
      if (!event) throw new PermanentEventError('Event fact is missing');
      const result = await runHandler(tx, { event, receipt: current });
      const status = result.outcome === 'skipped' ? 'skipped' : 'succeeded';
      const confirmed = await tx.update(deliveries).set({ status, result: { ...result }, finishedAt: now, lastError: null, ...clearLease })
        .where(owned(delivery)).returning({ id: deliveries.id });
      if (!confirmed.length) throw new EventLeaseLostError();
      await tx.update(eventConsumerAttempts).set({ status, finishedAt: now })
        .where(and(eq(eventConsumerAttempts.deliveryId, delivery.id), eq(eventConsumerAttempts.generation, delivery.generation)));
      committed = tx;
    });
    if (committed) await flushTransactionEffects(committed);
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2048);
    let final = false;
    await db.transaction(async (tx) => {
      const dead = error instanceof PermanentEventError || delivery.attempts >= delivery.maxAttempts;
      const changed = await tx.update(deliveries).set({ status: dead ? 'dead' : 'retrying', lastError: message,
        runAt: sql`clock_timestamp() + ${Math.min(300_000, 1000 * 2 ** Math.min(delivery.attempts, 8))} * interval '1 millisecond'`,
        finishedAt: dead ? now : null, ...clearLease,
      }).where(owned(delivery)).returning({ id: deliveries.id });
      final = dead && changed.length > 0;
      if (changed.length) await tx.update(eventConsumerAttempts).set({ status: 'failed', error: message, finishedAt: now })
        .where(and(eq(eventConsumerAttempts.deliveryId, delivery.id), eq(eventConsumerAttempts.generation, delivery.generation)));
    });
    if (final) captureException(error, { kind: 'event_failure', job: { type: delivery.consumerKey, id: delivery.id, attempt: delivery.attempts, maxAttempts: delivery.maxAttempts, final: true } });
    logger.warn('[domain-events] consumer did not confirm', { consumer: delivery.consumerKey, deliveryId: delivery.id, error: message,
      causeCode: (error as { cause?: { code?: string } })?.cause?.code,
      causeMessage: (error as { cause?: { message?: string } })?.cause?.message,
    });
  }
}

/** Failed consumer only; successful siblings and immutable facts are never reset. */
export async function retryEventConsumer(id: number): Promise<boolean> {
  return withAsyncSpan(
    'zenith.domain_event.retry',
    async () => {
      const [row] = await db.update(deliveries).set({ status: 'pending', attempts: 0, generation: sql`generation + 1`,
        runAt: now, finishedAt: null, lastError: null, ...clearLease,
      }).where(and(eq(deliveries.id, id), inArray(deliveries.status, ['dead', 'retrying']))).returning({ id: deliveries.id });
      return !!row;
    },
    {
      'zenith.async.kind': 'domain_event_retry',
      'zenith.event.delivery_id': id,
    },
  );
}
