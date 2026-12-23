import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const connection = process.env.TEST_DATABASE_URL;
describe.skipIf(!connection)('durable events real PostgreSQL transactions', () => {
  let database: typeof import('../../db');
  let tables: typeof import('../../db/schema/event-outbox');
  let publish: typeof import('./publish').publishEventInTx;
  let publishBatch: typeof import('./publish').publishNewStreamEventsInTx;
  let claim: typeof import('./engine').claimEventConsumers;
  let execute: typeof import('./engine').executeEventConsumer;
  let executeBatch: typeof import('./engine').executeEventConsumerBatch;
  let retry: typeof import('./engine').retryEventConsumer;
  const prefix = randomUUID();
  const ids: number[] = [];
  let failures = 1;
  beforeAll(async () => {
    const url = new URL(connection!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^\/zenith_review(?:_\d+)?$/.test(url.pathname))
      throw new Error('Requires local zenith_review');
    vi.stubEnv('DATABASE_URL', connection!);
    database = await import('../../db');
    tables = await import('../../db/schema/event-outbox');
    ({ publishEventInTx: publish, publishNewStreamEventsInTx: publishBatch } = await import('./publish'));
    ({
      claimEventConsumers: claim,
      executeEventConsumer: execute,
      executeEventConsumerBatch: executeBatch,
      retryEventConsumer: retry,
    } = await import('./engine'));
    const { registerEventConsumer, sealEventConsumerRegistry } = await import('./registry');
    registerEventConsumer({
      key: `integration:${prefix}`,
      matches: (event) => event.domain === prefix && !event.payload.batched,
      handle: async (tx, event) => {
        await tx.execute(sql`insert into outbox_test_effects (key) values (${event.eventId})`);
        if (event.payload.fail && failures-- > 0) throw new Error('injected failure after effect');
        if (event.payload.expire)
          await tx
            .update(tables.eventConsumerDeliveries)
            .set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` })
            .where(eq(tables.eventConsumerDeliveries.eventId, event.id));
        return { outcome: 'completed' };
      },
    });
    registerEventConsumer({
      key: `workflow.integration:${prefix}`,
      lane: 'analytics',
      matches: (event) => event.domain === prefix && event.payload.batched === true,
      handle: async (tx, event) => {
        await tx.execute(sql`insert into outbox_test_effects (key) values (${event.eventId})`);
        if (event.payload.fail) throw new Error('injected batch effect failure');
        return { outcome: 'completed' };
      },
    });
    sealEventConsumerRegistry();
    await database.db.execute(sql`create table if not exists outbox_test_effects (key uuid primary key)`);
  }, 120_000);
  afterAll(async () => {
    if (database) {
      if (ids.length) {
        await database.db.execute(
          sql`delete from outbox_test_effects where key in (select event_id from event_outbox where domain = ${prefix})`,
        );
        await database.db.delete(tables.eventOutbox).where(inArray(tables.eventOutbox.id, ids));
      }
      await database.closeDb();
    }
    vi.unstubAllEnvs();
  });
  const input = (key: string, payload = {}) => ({
    domain: prefix,
    eventType: `${prefix}.created`,
    tenantId: null,
    businessKey: key,
    orderingKey: `${prefix}:${key}`,
    subjectRefs: [{ type: 'workflow.instance', key, role: 'primary' as const }],
    payload,
  });
  it('rolls back event and receipts with the source business write', async () => {
    await expect(
      database.db.transaction(async (tx) => {
        await publish(tx, input('rollback'));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(
      await database.db.$count(
        tables.eventOutbox,
        and(eq(tables.eventOutbox.domain, prefix), eq(tables.eventOutbox.businessKey, 'rollback')),
      ),
    ).toBe(0);
  });
  it('reuses stable identity and rejects a conflicting semantic fact', async () => {
    const first = await database.db.transaction((tx) => publish(tx, input('same')));
    ids.push(first.id);
    const again = await database.db.transaction((tx) => publish(tx, input('same')));
    expect(again.eventId).toBe(first.eventId);
    await expect(database.db.transaction((tx) => publish(tx, input('same', { changed: true })))).rejects.toThrow(
      'conflicts',
    );
  });
  it('keeps batch order, consumer association and rollback atomicity', async () => {
    const instance = { id: 1, label: '原始快照', data: { values: [1, 2, 3] } };
    const batch = Array.from({ length: 5 }, (_, index) => {
      const eventId = randomUUID();
      const payload = index < 2 ? { index, instance } : index < 4 ? { index, task: instance } : { index, task: null };
      return { ...input(eventId, payload), eventId, orderingKey: prefix + ':batch' };
    });
    const readBatch = () =>
      database.db
        .select()
        .from(tables.eventOutbox)
        .where(eq(tables.eventOutbox.orderingKey, batch[0].orderingKey))
        .orderBy(tables.eventOutbox.id);
    await expect(
      database.db.transaction(async (tx) => {
        await tx.transaction(async (nested) => {
          await publishBatch(nested, batch);
          const [result] = await nested.execute<{ prepared: boolean }>(sql`
          select exists (select 1 from pg_prepared_statements
            where statement like ${'%insert into event_outbox%'}) as prepared
        `);
          expect(result.prepared).toBe(true);
        });
        throw new Error('reject batch');
      }),
    ).rejects.toThrow('reject batch');
    expect(await readBatch()).toEqual([]);
    await database.db.transaction(async (owner) => {
      const key = `platform:${prefix}:${batch[0].orderingKey}`;
      await owner.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      await expect(
        database.db.transaction(async (contender) => {
          await contender.execute(sql`set local lock_timeout='200ms'`);
          await publishBatch(contender, batch);
        }),
      ).rejects.toThrow(/lock timeout/);
    });
    expect(await readBatch()).toEqual([]);
    await database.db.transaction((tx) => publishBatch(tx, batch));
    const stored = await readBatch();
    ids.push(...stored.map((row) => row.id));
    expect(stored.map((row) => row.eventId)).toEqual(batch.map((row) => row.eventId));
    expect(stored.map((row) => row.payload)).toEqual(batch.map((row) => row.payload));
    expect(
      await database.db.$count(
        tables.eventConsumerDeliveries,
        inArray(
          tables.eventConsumerDeliveries.eventId,
          stored.map((row) => row.id),
        ),
      ),
    ).toBe(batch.length);
    await expect(database.db.transaction((tx) => publishBatch(tx, batch))).rejects.toThrow();
    const replay = await database.db.transaction((tx) => publish(tx, batch[0]));
    expect(replay.id).toBe(stored[0].id);
  });
  it('records workflow timeline subjects and watch intents in the same transaction', async () => {
    const { recordNewDomainEvents } = await import('../../services/platform/relations/events.service');
    const { domainEvents, domainEventSubjects } = await import('../../db/schema/entity-relations');
    const { entityWatchEvents } = await import('../../db/schema/entity-watches');
    const input = [1, 2].map((instanceId) => ({
      eventType: 'workflow.instance.approved' as const,
      tenantId: null,
      source: { type: 'workflow.instance', key: String(instanceId) },
      subjects: [{ type: 'workflow.instance', key: String(instanceId), role: 'primary' as const }],
      payload: { instanceId, status: 'approved' },
      dedupeKey: prefix + ':timeline:' + instanceId,
    }));
    const where = inArray(
      domainEvents.dedupeKey,
      input.map((fact) => fact.dedupeKey),
    );
    await expect(
      database.db.transaction(async (tx) => {
        await recordNewDomainEvents(tx, input);
        throw new Error('timeline rollback');
      }),
    ).rejects.toThrow('timeline rollback');
    expect(await database.db.$count(domainEvents, where)).toBe(0);
    await database.db.transaction((tx) => recordNewDomainEvents(tx, input));
    const facts = await database.db.select().from(domainEvents).where(where).orderBy(domainEvents.id);
    const keys = facts.map((fact) => fact.id);
    try {
      expect(facts.map((fact) => fact.dedupeKey)).toEqual(input.map((fact) => fact.dedupeKey));
      expect(await database.db.$count(domainEventSubjects, inArray(domainEventSubjects.eventId, keys))).toBe(2);
      expect(await database.db.$count(entityWatchEvents, inArray(entityWatchEvents.eventId, keys))).toBe(2);
    } finally {
      await database.db.delete(domainEvents).where(where);
    }
  });
  it('rolls back an effect on failure and applies it once after retry', async () => {
    const event = await database.db.transaction((tx) => publish(tx, input('retry', { fail: true })));
    ids.push(event.id);
    const delivery = (await claim(32)).find((row) => row.eventId === event.id)!;
    expect(delivery).toBeDefined();
    await execute(delivery);
    expect(
      (
        await database.db.execute<{ n: number }>(
          sql`select count(*)::int n from outbox_test_effects where key = ${event.eventId}`,
        )
      )[0].n,
    ).toBe(0);
    await retry(delivery.id);
    const next = (await claim(32)).find((row) => row.id === delivery.id)!;
    await execute(next);
    await execute(next);
    expect(
      (
        await database.db.execute<{ n: number }>(
          sql`select count(*)::int n from outbox_test_effects where key = ${event.eventId}`,
        )
      )[0].n,
    ).toBe(1);
    expect(
      await database.db.$count(tables.eventConsumerAttempts, eq(tables.eventConsumerAttempts.deliveryId, delivery.id)),
    ).toBe(2);
  });
  it('confirms bounded batches atomically and isolates a failing receipt after rollback', async () => {
    for (const [index, fail] of [false, true, false, false].entries()) {
      const fact = await database.db.transaction((tx) =>
        publish(tx, input(`consumer-batch-${index}`, { batched: true, fail })),
      );
      ids.push(fact.id);
    }
    const claimed = await Promise.all([claim(2, 'analytics'), claim(2, 'analytics')]);
    expect(claimed.map((batch) => batch.length)).toEqual([2, 2]);
    const rows = claimed.flat();
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.leaseToken)).size).toBe(4);
    const attempts = await database.db
      .select()
      .from(tables.eventConsumerAttempts)
      .where(
        inArray(
          tables.eventConsumerAttempts.deliveryId,
          rows.map((row) => row.id),
        ),
      );
    expect(attempts.map((attempt) => [attempt.deliveryId, attempt.generation, attempt.leaseToken]).sort()).toEqual(
      rows.map((row) => [row.id, row.generation, row.leaseToken]).sort(),
    );
    await executeBatch(rows.slice(2));
    await executeBatch(rows.slice(0, 2));
    const states = await database.db
      .select()
      .from(tables.eventConsumerDeliveries)
      .where(
        inArray(
          tables.eventConsumerDeliveries.id,
          rows.map((row) => row.id),
        ),
      );
    expect(states.filter((row) => row.status === 'succeeded')).toHaveLength(3);
    expect(states.filter((row) => row.status === 'retrying')).toHaveLength(1);
    const [{ n }] = await database.db.execute<{ n: number }>(sql`select count(*)::int n from outbox_test_effects
      where key in (select event_id from event_outbox where domain=${prefix} and payload->>'batched'='true')`);
    expect(n).toBe(3);
  });
  it('leaves a receipt pending when the attempt record cannot be inserted', async () => {
    const event = await database.db.transaction((tx) => publish(tx, input('attempt-conflict')));
    ids.push(event.id);
    const where = eq(tables.eventConsumerDeliveries.eventId, event.id);
    const [delivery] = await database.db.select().from(tables.eventConsumerDeliveries).where(where);
    const [attempt] = await database.db
      .insert(tables.eventConsumerAttempts)
      .values({
        deliveryId: delivery.id,
        generation: 1,
        attempt: 1,
        leaseToken: randomUUID(),
      })
      .returning({ id: tables.eventConsumerAttempts.id });
    try {
      await expect(claim(32)).rejects.toThrow();
      const [unchanged] = await database.db.select().from(tables.eventConsumerDeliveries).where(where);
      expect(unchanged).toMatchObject({ status: 'pending', attempts: 0, generation: 0, leaseToken: null });
    } finally {
      await database.db.delete(tables.eventConsumerAttempts).where(eq(tables.eventConsumerAttempts.id, attempt.id));
    }
  });
  it('claims only the earliest unsettled receipt for a consumer stream', async () => {
    const orderingKey = prefix + ':claim-order';
    const events = await database.db.transaction(async (tx) => [
      await publish(tx, { ...input('claim-order-first'), orderingKey }),
      await publish(tx, { ...input('claim-order-second'), orderingKey }),
    ]);
    ids.push(...events.map((event) => event.id));
    const relevant = (row: Awaited<ReturnType<typeof claim>>[number]) =>
      events.some((event) => event.id === row.eventId);
    const [first] = (await claim(32)).filter(relevant);
    expect(first.eventId).toBe(events[0].id);
    expect((await claim(32)).filter(relevant)).toEqual([]);
    await execute(first);
    const second = (await claim(32)).filter(relevant);
    expect(second.map((row) => row.eventId)).toEqual([events[1].id]);
    await execute(second[0]);
  });
  it('rolls back local effects when the lease expires before receipt confirmation', async () => {
    const event = await database.db.transaction((tx) => publish(tx, input('lost', { expire: true })));
    ids.push(event.id);
    const delivery = (await claim(32)).find((row) => row.eventId === event.id)!;
    await execute(delivery);
    expect(
      (
        await database.db.execute<{ n: number }>(
          sql`select count(*)::int n from outbox_test_effects where key = ${event.eventId}`,
        )
      )[0].n,
    ).toBe(0);
  });
  it('completes the unlocked receipt while its batch neighbor is locked, then recovers without restarting', async () => {
    const events = await database.db.transaction(async (tx) => {
      const first = await publish(tx, input('blocked-batch', { batched: true }));
      const other = await publish(tx, input('unblocked-batch', { batched: true }));
      return [first, other];
    });
    ids.push(...events.map((event) => event.id));
    const claimed = (await claim(32, 'analytics')).filter((row) => events.some((event) => event.id === row.eventId));
    expect(claimed).toHaveLength(2);
    const [blocked, unblocked] = claimed;
    const held = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const hold = database.db.transaction(async (tx) => {
      await tx
        .select({ id: tables.eventConsumerDeliveries.id })
        .from(tables.eventConsumerDeliveries)
        .where(eq(tables.eventConsumerDeliveries.id, blocked.id))
        .for('update');
      held.resolve();
      await released.promise;
    });
    await Promise.race([held.promise, hold]);
    const processing = executeBatch(claimed);
    try {
      const state = await Promise.race([processing.then(() => 'completed'), sleep(2000, 'blocked', { ref: false })]);
      if (state === 'blocked') {
        const waiting = await database.db
          .execute(sql`select pid, pg_blocking_pids(pid) blockers, wait_event_type, wait_event
          from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
        console.info('Outbox row lock reproduction', waiting);
      }
      expect(state).toBe('completed');
      const receipts = await database.db
        .select()
        .from(tables.eventConsumerDeliveries)
        .where(inArray(tables.eventConsumerDeliveries.id, [blocked.id, unblocked.id]));
      expect(receipts.find((row) => row.id === unblocked.id)?.status).toBe('succeeded');
      expect(receipts.find((row) => row.id === blocked.id)?.status).toBe('running');
    } finally {
      released.resolve();
      await hold;
      await processing;
    }
    // Use the real reconciliation on the next polling interval, with an expired test lease.
    await database.db
      .update(tables.eventConsumerDeliveries)
      .set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(tables.eventConsumerDeliveries.id, blocked.id));
    await expect
      .poll(
        async () => {
          const recovered = (await claim(32, 'analytics')).find((row) => row.id === blocked.id);
          if (recovered) await execute(recovered);
          return recovered?.generation;
        },
        { timeout: 4500, interval: 250 },
      )
      .toBe(blocked.generation + 1);
    await execute(blocked);
    const [effects] = await database.db.execute<{ n: number }>(sql`select count(*)::int n from outbox_test_effects
      where key in (${events[0].eventId}::uuid, ${events[1].eventId}::uuid)`);
    expect(effects.n).toBe(2);
  }, 12_000);
  it('bounds failure settlement when another transaction holds the attempt row', async () => {
    const event = await database.db.transaction((tx) =>
      publish(tx, input('locked-attempt', { batched: true, fail: true })),
    );
    ids.push(event.id);
    const delivery = (await claim(32, 'analytics')).find((row) => row.eventId === event.id)!;
    const held = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const hold = database.db.transaction(async (tx) => {
      await tx
        .select({ id: tables.eventConsumerAttempts.id })
        .from(tables.eventConsumerAttempts)
        .where(eq(tables.eventConsumerAttempts.deliveryId, delivery.id))
        .for('update');
      held.resolve();
      await released.promise;
    });
    await Promise.race([held.promise, hold]);
    const processing = execute(delivery);
    try {
      await expect(
        Promise.race([processing.then(() => 'completed'), sleep(3000, 'blocked', { ref: false })]),
      ).resolves.toBe('completed');
      const [receipt] = await database.db
        .select()
        .from(tables.eventConsumerDeliveries)
        .where(eq(tables.eventConsumerDeliveries.id, delivery.id));
      expect(receipt).toMatchObject({
        status: 'running',
        generation: delivery.generation,
        leaseToken: delivery.leaseToken,
      });
      const [effect] = await database.db.execute<{ n: number }>(
        sql`select count(*)::int n from outbox_test_effects where key=${event.eventId}`,
      );
      expect(effect.n).toBe(0);
    } finally {
      released.resolve();
      await hold;
      await processing;
    }
  });
  it('executes job-monitor health queries for domain and payment consumers', async () => {
    const monitor = await import('./monitor');
    const payment = await import('../../services/payment/payment-events.service');
    for (const health of [await monitor.getDomainEventConsumerHealth(), await payment.getPaymentEventHealth()]) {
      expect(health.counts.pending).toBeGreaterThanOrEqual(0);
    }
    expect(Array.isArray(await monitor.listStuckDomainEventConsumers(5))).toBe(true);
    expect(Array.isArray(await payment.listStuckPaymentEvents(5))).toBe(true);
  });
});
