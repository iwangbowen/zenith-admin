import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import { db } from '../../db';
import {
  eventConsumerAttempts,
  eventConsumerDeliveries as deliveries,
  eventOutbox,
  type ConsumerDeliveryRow,
} from '../../db/schema/event-outbox';
import type { DbTransaction } from '../../db/types';
import { flushTransactionEffects } from '../transaction-effects';
import logger from '../logger';
import { runWithCorrelationId, runWithParentRef } from '../context';
import { withAsyncSpan, withPersistedBusinessBatchSpan, withPersistedBusinessSpan } from '../telemetry-context';
import {
  EventLeaseLostError,
  getEventConsumer,
  PermanentEventError,
  type ClaimedFact,
  type ConsumerResult,
} from './registry';
import { captureException } from '../error-tracking/reporter';
import { runInEventConsumer, runWithEventBatchReads } from './context';
import { getPgErrorCode } from '../db-errors';

const now = sql`clock_timestamp()`;
// Consumers only perform local transactional work; long-running/external work must be handed off.
// Five minutes covers bounded multi-step settlements while still recovering a crashed process promptly.
const leaseMs = 5 * 60_000;
const workflowLeaseMs = 35_000;
const clearLease = { leaseToken: null, leaseUntil: null };
export type ClaimedDelivery = Pick<
  ConsumerDeliveryRow,
  'id' | 'eventId' | 'consumerKey' | 'attempts' | 'maxAttempts' | 'generation'
> & { leaseToken: string };

function owned(delivery: ClaimedDelivery) {
  return and(
    eq(deliveries.id, delivery.id),
    eq(deliveries.status, 'running'),
    eq(deliveries.generation, delivery.generation),
    eq(deliveries.leaseToken, delivery.leaseToken),
    gt(deliveries.leaseUntil, now),
  );
}

/** Switch the current transaction to the event's tenant scope before touching tenant rows. */
async function applyEventTenantScope(tx: DbTransaction, tenantId: number | null | undefined) {
  if (tenantId != null) {
    await tx.execute(
      sql`select set_config('app.tenant_scope', 'tenant', true), set_config('app.tenant_id', ${String(tenantId)}, true), set_config('app.actor_user_id', '', true)`,
    );
    return;
  }
  await tx.execute(
    sql`select set_config('app.tenant_scope', 'system', true), set_config('app.tenant_id', '', true), set_config('app.actor_user_id', '', true)`,
  );
}

function eventTenantScopeKey(tenantId: number | null | undefined) {
  return tenantId == null ? 'system' : `tenant:${tenantId}`;
}

function runHandler(tx: DbTransaction, { event, receipt }: ClaimedFact) {
  const consumer = getEventConsumer(receipt.consumerKey);
  const parentRef = `event:${event.eventId.replaceAll('-', '').slice(0, 25)}`;
  return runWithCorrelationId(event.correlationId ?? event.eventId, () =>
    runWithParentRef(parentRef, () =>
      withPersistedBusinessSpan(
        'zenith.domain_event.consume',
        event,
        () => runInEventConsumer(receipt.consumerKey, () => consumer.handle(tx, event, receipt)),
        {
          'zenith.async.kind': 'domain_event_consumer',
          'zenith.event.consumer': receipt.consumerKey,
          'zenith.event.lane': receipt.lane,
          'zenith.event.attempt': receipt.attempts,
        },
        { linkCurrent: true },
      ),
    ),
  );
}

async function setConsumerTimeouts(tx: DbTransaction, bounded: boolean, claiming = false) {
  if (!bounded) {
    await tx.execute(sql`select set_config('statement_timeout','15s',true), set_config('lock_timeout','5s',true)`);
    return;
  }
  // The ready index supplies the required order. A bulk scan and sort does thousands of
  // predecessor checks before LIMIT on a backlog; an ordered scan stops as soon as slots fill.
  await tx.execute(sql`select set_config('statement_timeout','8s',true), set_config('lock_timeout','1s',true),
    set_config('idle_in_transaction_session_timeout','10s',true),
    case when current_setting('server_version_num')::integer >= 170000 then set_config('transaction_timeout','20s',true) end
    ${claiming ? sql`, set_config('enable_sort','off',true), set_config('jit','off',true)` : sql.empty()}`);
}

function isDatabaseDelay(error: unknown) {
  const code = getPgErrorCode(error);
  return code === '55P03' || code === '57014' || code === '25P03' || code === '25P04' || code === 'QUEUE_TIMEOUT';
}

/** Cancel a queued driver lease and wait for it to settle before freeing the ledger slot. */
async function consumerTransaction<T>(
  bounded: boolean,
  run: (tx: DbTransaction) => Promise<T>,
  claiming = false,
): Promise<T> {
  if (!bounded)
    return db.transaction(async (tx) => {
      await setConsumerTimeouts(tx, false);
      return run(tx);
    });
  const acquire = new AbortController();
  const timer = setTimeout(() => acquire.abort(), 3000).unref();
  const transaction = db.transaction(async (tx) => {
    clearTimeout(timer);
    if (acquire.signal.aborted)
      throw Object.assign(new Error('Timed out acquiring a consumer transaction'), { code: 'QUEUE_TIMEOUT' });
    await setConsumerTimeouts(tx, true, claiming);
    return run(tx);
  });
  try {
    if ('signal' in transaction && typeof transaction.signal === 'function') transaction.signal(acquire.signal);
    return await transaction;
  } finally {
    clearTimeout(timer);
  }
}

type Confirmation = Pick<ConsumerDeliveryRow, 'id' | 'generation' | 'leaseToken'> & { result: ConsumerResult };

async function confirmConsumerBatch(tx: DbTransaction, confirmations: readonly Confirmation[]) {
  const payload = JSON.stringify(
    confirmations.map((row) => ({
      id: row.id,
      generation: row.generation,
      lease: row.leaseToken,
      status: row.result.outcome === 'skipped' ? 'skipped' : 'succeeded',
      result: row.result,
    })),
  );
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
  if (totals?.deliveries !== confirmations.length || totals.attempts !== confirmations.length)
    throw new EventLeaseLostError();
}

/** The scheduler claims bounded independent receipts. A failed batch is rolled back before isolated retries. */
export async function executeEventConsumerBatch(batch: readonly ClaimedDelivery[]): Promise<void> {
  const workflow = batch.filter((row) => row.consumerKey.startsWith('workflow.'));
  const singles = batch.filter((row) => !row.consumerKey.startsWith('workflow.'));
  if (workflow.length <= 1) {
    for (const row of batch) await executeEventConsumer(row);
    return;
  }
  for (const row of singles) await executeEventConsumer(row);
  const skipped = await settleWorkflowBatch(workflow);
  if (!skipped.length) return;
  // Concurrent claims can briefly lock a newly updated tuple while PostgreSQL rechecks their snapshot.
  // Retry only the missing lease owners, after releasing every lock from the successful batch.
  await sleep(25);
  if (skipped.length === 1) await executeEventConsumer(skipped[0]);
  else await settleWorkflowBatch(skipped);
}

async function settleWorkflowBatch(workflow: readonly ClaimedDelivery[]): Promise<ClaimedDelivery[]> {
  let committed: DbTransaction | undefined;
  let skipped: ClaimedDelivery[] = [];
  try {
    await consumerTransaction(true, (tx) =>
      runWithEventBatchReads(async () => {
        const receiptById = new Map(workflow.map((row) => [row.id, row]));
        const locked: ClaimedFact[] = await tx
          .select({ event: eventOutbox, receipt: deliveries })
          .from(deliveries)
          .innerJoin(eventOutbox, eq(deliveries.eventId, eventOutbox.id))
          .where(
            and(
              inArray(
                deliveries.id,
                workflow.map((row) => row.id),
              ),
              eq(deliveries.status, 'running'),
              gt(deliveries.leaseUntil, now),
            ),
          )
          .orderBy(asc(deliveries.id))
          .for('no key update', { of: deliveries, skipLocked: true });
        const facts = locked.filter(({ receipt }) => {
          const claimed = receiptById.get(receipt.id);
          return claimed?.generation === receipt.generation && claimed.leaseToken === receipt.leaseToken;
        });
        for (const { receipt } of locked) receiptById.delete(receipt.id);
        skipped = [...receiptById.values()];
        if (!facts.length) return;
        const confirmations: Confirmation[] = [];
        const groups = new Map<string, { consumerKey: string; tenantId: number | null; facts: ClaimedFact[] }>();
        for (const fact of facts) {
          const tenantId = fact.event.tenantId ?? null;
          const groupKey = `${fact.receipt.consumerKey}\u0000${eventTenantScopeKey(tenantId)}`;
          const existing = groups.get(groupKey) ?? { consumerKey: fact.receipt.consumerKey, tenantId, facts: [] };
          existing.facts.push(fact);
          groups.set(groupKey, existing);
        }
        for (const group of groups.values()) {
          await applyEventTenantScope(tx, group.tenantId);
          const handler = getEventConsumer(group.consumerKey).handleBatch;
          if (handler && group.facts.length > 1) {
            const results = await withPersistedBusinessBatchSpan(
              'zenith.domain_event.consume_batch',
              group.facts.map((fact) => fact.event),
              () => runInEventConsumer(group.consumerKey, () => handler(tx, group.facts)),
              {
                'zenith.async.kind': 'domain_event_consumer_batch',
                'zenith.event.consumer': group.consumerKey,
                'zenith.event.batch_size': group.facts.length,
              },
              { linkCurrent: true },
            );
            if (results.length !== group.facts.length)
              throw new Error('Consumer batch returned an invalid result count');
            confirmations.push(...group.facts.map((fact, index) => ({ ...fact.receipt, result: results[index] })));
          } else {
            for (const fact of group.facts) confirmations.push({ ...fact.receipt, result: await runHandler(tx, fact) });
          }
        }
        await confirmConsumerBatch(tx, confirmations);
        committed = tx;
      }),
    );
  } catch (error) {
    if (isDatabaseDelay(error)) {
      logger.warn('[domain-events] batch interrupted; leases will be reconciled', {
        code: getPgErrorCode(error),
        size: workflow.length,
      });
      return [];
    }
    logger.debug('[domain-events] batch rolled back; executing receipts independently', {
      error,
      size: workflow.length,
    });
    for (const row of workflow) await executeEventConsumer(row);
    return [];
  }
  if (committed) await flushTransactionEffects(committed);
  return skipped;
}

type EventLane = 'business' | 'analytics';
const nextReconcile: Record<EventLane, number> = { business: 0, analytics: 0 };

async function recoverExpiredConsumers(lane: EventLane): Promise<void> {
  await consumerTransaction(true, async (tx) => {
    await tx.execute(sql`with recovered as (
    update event_consumer_deliveries
    set status = case when attempts >= max_attempts then 'dead' else 'retrying' end,
      last_error = 'Consumer lease expired before confirmation',
      run_at = clock_timestamp() + interval '1 second', lease_token = null, lease_until = null,
      finished_at = case when attempts >= max_attempts then clock_timestamp() else null end
    where id in (
      select id from event_consumer_deliveries where lane = ${lane} and status = 'running'
        and lease_until <= statement_timestamp() order by lease_until,id limit 100 for no key update skip locked
    ) returning id,generation
  )
  update event_consumer_attempts as attempt
  set status='failed', finished_at=clock_timestamp(), error='Consumer lease expired before confirmation'
  from recovered where attempt.delivery_id=recovered.id and attempt.generation=recovered.generation
    and attempt.status='running'`);
  });
}

export async function claimEventConsumers(available: number, lane: EventLane = 'business'): Promise<ClaimedDelivery[]> {
  if (available <= 0) return [];
  if (performance.now() >= nextReconcile[lane]) {
    nextReconcile[lane] = performance.now() + 2000;
    try {
      await recoverExpiredConsumers(lane);
    } catch (error) {
      if (!isDatabaseDelay(error)) throw error;
      logger.warn('[domain-events] lease reconciliation deferred', { lane, code: getPgErrorCode(error) });
    }
  }
  return consumerTransaction(
    true,
    async (tx) =>
      tx.execute<ClaimedDelivery>(sql`with ready as (
      select d.id from event_consumer_deliveries d
      where d.lane = ${lane} and d.status in ('pending','retrying') and d.run_at <= statement_timestamp() and d.attempts < d.max_attempts
      and (select true from event_consumer_deliveries older
        where older.consumer_key = d.consumer_key and older.ordering_key = d.ordering_key and older.event_id < d.event_id
        and older.status not in ('succeeded','skipped') limit 1) is null
      and not exists (select 1 from jsonb_array_elements_text(d.after) dependency(key)
        where not exists (select 1 from event_consumer_deliveries prerequisite
          where prerequisite.event_id = d.event_id and prerequisite.consumer_key = dependency.key
          and prerequisite.status in ('succeeded','skipped')))
      order by d.run_at,d.id limit ${Math.min(available, 32)} for no key update of d skip locked
    ), claimed as (
      update event_consumer_deliveries d set status='running', attempts=d.attempts+1, generation=d.generation+1,
        lease_token=gen_random_uuid(), lease_until=clock_timestamp() +
          (case when d.consumer_key like 'workflow.%' then ${workflowLeaseMs}::integer else ${leaseMs}::integer end) * interval '1 millisecond'
      from ready where d.id=ready.id
      returning d.id,d.event_id,d.consumer_key,d.attempts,d.max_attempts,d.generation,d.lease_token,d.run_at
    ), started as (
      insert into event_consumer_attempts (delivery_id,generation,attempt,lease_token)
      select id,generation,attempts,lease_token from claimed
      returning delivery_id
    )
    select c.id,c.event_id as "eventId",c.consumer_key as "consumerKey",c.attempts,
      c.max_attempts as "maxAttempts",c.generation,c.lease_token as "leaseToken"
    from claimed c join started s on s.delivery_id=c.id order by c.run_at,c.id`),
    true,
  );
}

/** A failed lease confirmation rolls back the effect as well as the receipt. */
export async function executeEventConsumer(delivery: ClaimedDelivery): Promise<void> {
  let committed: DbTransaction | undefined;
  try {
    await consumerTransaction(delivery.consumerKey.startsWith('workflow.'), async (tx) => {
      const [current] = await tx.select().from(deliveries).where(owned(delivery)).for('no key update');
      if (!current) return;
      const [event] = await tx.select().from(eventOutbox).where(eq(eventOutbox.id, current.eventId));
      if (!event) throw new PermanentEventError('Event fact is missing');
      await applyEventTenantScope(tx, event.tenantId);
      const result = await runHandler(tx, { event, receipt: current });
      const status = result.outcome === 'skipped' ? 'skipped' : 'succeeded';
      const confirmed = await tx
        .update(deliveries)
        .set({ status, result: { ...result }, finishedAt: now, lastError: null, ...clearLease })
        .where(owned(delivery))
        .returning({ id: deliveries.id });
      if (!confirmed.length) throw new EventLeaseLostError();
      const [attempt] = await tx
        .update(eventConsumerAttempts)
        .set({ status, finishedAt: now })
        .where(
          and(
            eq(eventConsumerAttempts.deliveryId, delivery.id),
            eq(eventConsumerAttempts.generation, delivery.generation),
            eq(eventConsumerAttempts.leaseToken, delivery.leaseToken),
            eq(eventConsumerAttempts.status, 'running'),
          ),
        )
        .returning({ id: eventConsumerAttempts.id });
      if (!attempt) throw new EventLeaseLostError();
      committed = tx;
    });
    if (committed) await flushTransactionEffects(committed);
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const message = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2048);
    const dead = error instanceof PermanentEventError || delivery.attempts >= delivery.maxAttempts;
    const final = await consumerTransaction(true, async (tx) => {
      const [current] = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(owned(delivery))
        .for('no key update', { skipLocked: true });
      if (!current) return false;
      const changed = await tx
        .update(deliveries)
        .set({
          status: dead ? 'dead' : 'retrying',
          lastError: message,
          runAt: sql`clock_timestamp() + ${Math.min(300_000, 1000 * 2 ** Math.min(delivery.attempts, 8))} * interval '1 millisecond'`,
          finishedAt: dead ? now : null,
          ...clearLease,
        })
        .where(owned(delivery))
        .returning({ id: deliveries.id });
      if (changed.length)
        await tx
          .update(eventConsumerAttempts)
          .set({ status: 'failed', error: message, finishedAt: now })
          .where(
            and(
              eq(eventConsumerAttempts.deliveryId, delivery.id),
              eq(eventConsumerAttempts.generation, delivery.generation),
            ),
          );
      return dead && changed.length > 0;
    }).catch((settlementError) => {
      if (!isDatabaseDelay(settlementError)) throw settlementError;
      logger.warn('[domain-events] failure settlement deferred', {
        deliveryId: delivery.id,
        code: getPgErrorCode(settlementError),
      });
      return false;
    });
    if (final)
      captureException(error, {
        kind: 'event_failure',
        job: {
          type: delivery.consumerKey,
          id: delivery.id,
          attempt: delivery.attempts,
          maxAttempts: delivery.maxAttempts,
          final: true,
        },
      });
    logger.warn('[domain-events] consumer did not confirm', {
      consumer: delivery.consumerKey,
      deliveryId: delivery.id,
      error: message,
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
      const [row] = await db
        .update(deliveries)
        .set({
          status: 'pending',
          attempts: 0,
          generation: sql`generation + 1`,
          runAt: now,
          finishedAt: null,
          lastError: null,
          ...clearLease,
        })
        .where(and(eq(deliveries.id, id), inArray(deliveries.status, ['dead', 'retrying'])))
        .returning({ id: deliveries.id });
      return !!row;
    },
    {
      'zenith.async.kind': 'domain_event_retry',
      'zenith.event.delivery_id': id,
    },
  );
}
