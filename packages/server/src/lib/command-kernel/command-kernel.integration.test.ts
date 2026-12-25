import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const databaseUrl = process.env.COMMAND_KERNEL_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('Command Kernel real PostgreSQL integration', () => {
  let database: typeof import('../../db');
  let schema: typeof import('../../db/schema');
  let kernel: typeof import('./index');
  let worker: typeof import('./worker');
  let contextModule: typeof import('./context');
  let scopeModule: typeof import('../../db/scope');
  let tenantA: number;
  let tenantB: number;
  const label = `ck-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('COMMAND_KERNEL_TEST_DATABASE_URL must target a local disposable database');
    }
    vi.stubEnv('DATABASE_URL', databaseUrl!);
    vi.stubEnv('MULTI_TENANT_MODE', 'true');
    vi.resetModules();
    database = await import('../../db');
    schema = await import('../../db/schema');
    kernel = await import('./index');
    worker = await import('./worker');
    contextModule = await import('./context');
    scopeModule = await import('../../db/scope');
    const rows = await scopeModule.withSystemDbScope('command-kernel-test:fixtures', async () => {
      const inserted = await database.db
        .insert(schema.tenants)
        .values([
          { name: `CK A ${label}`, code: `${label}-a` },
          { name: `CK B ${label}`, code: `${label}-b` },
        ])
        .returning({ id: schema.tenants.id });
      return inserted;
    });
    tenantA = rows[0].id;
    tenantB = rows[1].id;
  });

  afterAll(async () => {
    if (!database) return;
    await scopeModule
      .withSystemDbScope('command-kernel-test:cleanup', async () => {
        await database.db.delete(schema.commands).where(eq(schema.commands.scopeKey, `user:${tenantA}:101`));
        await database.db.delete(schema.commands).where(eq(schema.commands.scopeKey, `user:${tenantB}:102`));
        await database.db.delete(schema.tenants).where(eq(schema.tenants.id, tenantA));
        await database.db.delete(schema.tenants).where(eq(schema.tenants.id, tenantB));
      })
      .catch(() => undefined);
    await database.closeDb();
    vi.unstubAllEnvs();
  });

  function actorContext(tenantId: number, userId: number) {
    return contextModule.buildCommandContext({
      tenantId,
      kind: 'user',
      actorId: userId,
      actorUserId: userId,
    });
  }

  function readStatus(tenantId: number, commandId: string, scopeKey: string) {
    return scopeModule.withDbScope({ mode: 'tenant', tenantId }, () => kernel.getCommandForScope(commandId, scopeKey));
  }

  it('replays sync commands, rejects request conflicts and isolates scopes under RLS', async () => {
    const contextA = actorContext(tenantA, 101);
    const contextB = actorContext(tenantB, 102);
    const key = `sync-${randomUUID()}`;
    const first = await kernel.executeSyncCommand({
      context: contextA,
      commandType: 'test.sync.echo',
      idempotencyKey: key,
      input: { body: { amount: 100 } },
      run: async () => ({ data: { ok: true, amount: 100 }, message: 'created' }),
    });
    expect(first).toMatchObject({ replayed: false, data: { ok: true, amount: 100 } });

    const replay = await kernel.executeSyncCommand({
      context: contextA,
      commandType: 'test.sync.echo',
      idempotencyKey: key,
      input: { body: { amount: 100 } },
      run: async () => {
        throw new Error('handler must not rerun on replay');
      },
    });
    expect(replay).toMatchObject({ commandId: first.commandId, replayed: true, data: { ok: true, amount: 100 } });

    await expect(
      kernel.executeSyncCommand({
        context: contextA,
        commandType: 'test.sync.echo',
        idempotencyKey: key,
        input: { body: { amount: 200 } },
        run: async () => ({ data: null }),
      }),
    ).rejects.toMatchObject({ status: 409, reason: 'idempotency_key_conflict' });

    // 另一个租户即使拿到相同 key 和 commandId，也被作用域与 RLS 隔离。
    const otherTenant = await kernel.executeSyncCommand({
      context: contextB,
      commandType: 'test.sync.echo',
      idempotencyKey: key,
      input: { body: { amount: 100 } },
      run: async () => ({ data: { ok: true, owner: 'B' } }),
    });
    expect(otherTenant.commandId).not.toBe(first.commandId);
    expect(otherTenant.replayed).toBe(false);
    await expect(readStatus(tenantB, first.commandId, contextB.scopeKey)).resolves.toBeNull();
    const visibleToA = await readStatus(tenantA, first.commandId, contextA.scopeKey);
    expect(visibleToA?.command.id).toBe(first.commandId);
  });

  it('returns 425 while the same sync command key is in flight and replays after commit', async () => {
    const context = actorContext(tenantA, 101);
    const key = `sync-lock-${randomUUID()}`;
    const first = kernel.executeSyncCommand({
      context,
      commandType: 'test.sync.slow',
      idempotencyKey: key,
      input: { body: {} },
      run: async () => {
        await sleep(250);
        return { data: { slow: true } };
      },
    });
    await sleep(40);
    await expect(
      kernel.executeSyncCommand({
        context,
        commandType: 'test.sync.slow',
        idempotencyKey: key,
        input: { body: {} },
        run: async () => ({ data: { shouldNotRun: true } }),
      }),
    ).rejects.toMatchObject({ status: 425, reason: 'idempotency_in_progress' });
    const settled = await first;
    expect(settled.replayed).toBe(false);
    const replay = await kernel.executeSyncCommand({
      context,
      commandType: 'test.sync.slow',
      idempotencyKey: key,
      input: { body: {} },
      run: async () => ({ data: { shouldNotRun: true } }),
    });
    expect(replay).toMatchObject({ commandId: settled.commandId, replayed: true, data: { slow: true } });
  });

  it('runs durable effects through the worker, finalizes results and dead-letters permanent failures', async () => {
    const context = actorContext(tenantA, 101);
    worker.registerCommandEffectHandler('test.effect.ok', async ({ payload }) => ({
      data: { echo: payload },
      resourceRef: { type: 'test.resource', id: 42 },
    }));
    worker.registerCommandEffectHandler('test.effect.permanent', async () => {
      throw new worker.PermanentCommandEffectError('permanent failure');
    });

    const okKey = `durable-ok-${randomUUID()}`;
    const accepted = await kernel.createDurableCommand({
      context,
      commandType: 'test.durable.ok',
      idempotencyKey: okKey,
      input: { body: { x: 1 } },
      accept: async () => ({
        effects: [{ effectKey: 'e1', effectType: 'test.effect.ok', payload: { x: 1 } }],
        resourceRef: { type: 'test.resource', id: 42 },
      }),
    });
    expect(accepted).toMatchObject({ replayed: false, status: 'pending' });
    await sleep(20);
    const claimed = await kernel.claimDueCommandEffects(16);
    const effect = claimed.find((item) => item.commandId === accepted.commandId);
    expect(effect).toBeDefined();
    // 模拟 Worker 在租约内崩溃：租约过期后另一 Worker 重领并继续执行。
    await scopeModule.withSystemDbScope('command-kernel-test:expire-lease', async () => {
      await database.db
        .update(schema.commandEffects)
        .set({ leaseExpiresAt: new Date(Date.now() - 5000) })
        .where(eq(schema.commandEffects.id, effect!.id));
    });
    const reclaimed = await kernel.claimDueCommandEffects(16);
    const reclaimedEffect = reclaimed.find((item) => item.commandId === accepted.commandId);
    expect(reclaimedEffect).toMatchObject({ id: effect!.id, attempts: 2 });
    await kernel.executeClaimedCommandEffect(reclaimedEffect!);

    const status = await readStatus(tenantA, accepted.commandId, context.scopeKey);
    expect(status?.command).toMatchObject({ status: 'succeeded', resourceRef: { type: 'test.resource', id: 42 } });
    expect(status?.result).toEqual({ echo: { x: 1 } });

    const replay = await kernel.createDurableCommand({
      context,
      commandType: 'test.durable.ok',
      idempotencyKey: okKey,
      input: { body: { x: 1 } },
      accept: async () => {
        throw new Error('accept must not rerun on durable replay');
      },
    });
    expect(replay).toMatchObject({ commandId: accepted.commandId, replayed: true, status: 'succeeded' });

    const dead = await kernel.createDurableCommand({
      context,
      commandType: 'test.durable.dead',
      idempotencyKey: `durable-dead-${randomUUID()}`,
      input: { body: {} },
      accept: async () => ({
        effects: [{ effectKey: 'e1', effectType: 'test.effect.permanent', payload: null }],
      }),
    });
    await sleep(20);
    const deadEffects = await kernel.claimDueCommandEffects(16);
    const deadEffect = deadEffects.find((item) => item.commandId === dead.commandId);
    expect(deadEffect).toBeDefined();
    await kernel.executeClaimedCommandEffect(deadEffect!);
    const deadStatus = await readStatus(tenantA, dead.commandId, context.scopeKey);
    expect(deadStatus?.command).toMatchObject({ status: 'failed', resultStatus: 500 });
    const storedEffect = await scopeModule.withDbScope({ mode: 'tenant', tenantId: tenantA }, async () => {
      const [row] = await database.db
        .select()
        .from(schema.commandEffects)
        .where(eq(schema.commandEffects.commandId, dead.commandId))
        .limit(1);
      return row;
    });
    expect(storedEffect?.status).toBe('dead');
  });

  it('cleans up expired terminal commands without deleting active ones', async () => {
    const context = actorContext(tenantA, 101);
    const expired = await kernel.executeSyncCommand({
      context,
      commandType: 'test.sync.expiring',
      idempotencyKey: `expire-${randomUUID()}`,
      input: { body: {} },
      retentionSeconds: 0,
      run: async () => ({ data: { expired: true } }),
    });
    await sleep(20);
    const deleted = await kernel.cleanupExpiredCommands();
    expect(deleted).toBeGreaterThanOrEqual(1);
    await expect(readStatus(tenantA, expired.commandId, context.scopeKey)).resolves.toBeNull();
  });
});
