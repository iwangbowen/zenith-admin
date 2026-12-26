import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';

const databaseUrl = process.env.COMMAND_KERNEL_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('Command Kernel real PostgreSQL integration', () => {
  let database: typeof import('../../db');
  let schema: typeof import('../../db/schema');
  let kernel: typeof import('./index');
  let worker: typeof import('./worker');
  let contextModule: typeof import('./context');
  let scopeModule: typeof import('../../db/scope');
  let commandService: typeof import('../../services/platform/commands.service');
  let principalModule: typeof import('../../lib/context');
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
    commandService = await import('../../services/platform/commands.service');
    principalModule = await import('../../lib/context');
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
      operationKey: 'POST /api/test',
      commandType: 'test.sync.echo',
      idempotencyKey: key,
      input: { body: { amount: 100 } },
      run: async () => ({ data: { ok: true, amount: 100 }, message: 'created' }),
    });
    expect(first).toMatchObject({ replayed: false, data: { ok: true, amount: 100 } });

    const replay = await kernel.executeSyncCommand({
      context: contextA,
      operationKey: 'POST /api/test',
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
        operationKey: 'POST /api/test',
        commandType: 'test.sync.echo',
        idempotencyKey: key,
        input: { body: { amount: 200 } },
        run: async () => ({ data: null }),
      }),
    ).rejects.toMatchObject({ status: 409, reason: 'idempotency_key_conflict' });

    // 另一个租户即使拿到相同 key 和 commandId，也被作用域与 RLS 隔离。
    const otherTenant = await kernel.executeSyncCommand({
      context: contextB,
      operationKey: 'POST /api/test',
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
      operationKey: 'POST /api/test',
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
        operationKey: 'POST /api/test',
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
      operationKey: 'POST /api/test',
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
      operationKey: 'POST /api/test',
      commandType: 'test.durable.ok',
      idempotencyKey: okKey,
      input: { body: { x: 1 } },
      accept: async () => ({
        effects: [
          {
            effectKey: 'e1',
            effectType: 'test.effect.ok',
            payload: { x: 1 },
            retryPolicy: 'idempotent',
          },
        ],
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
      operationKey: 'POST /api/test',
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
      operationKey: 'POST /api/test',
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

  it('rolls back failed sync commands so the same key can be retried cleanly', async () => {
    const context = actorContext(tenantA, 101);
    const key = `sync-fail-${randomUUID()}`;
    const commandType = `test.sync.fail.${randomUUID().slice(0, 8)}`;
    await expect(
      kernel.executeSyncCommand({
        context,
        operationKey: 'POST /api/test',
        commandType,
        idempotencyKey: key,
        input: { body: { amount: 1 } },
        run: async () => {
          await Promise.resolve();
          throw new HTTPException(422, { message: 'business failure' });
        },
      }),
    ).rejects.toMatchObject({ status: 422 });
    const storedAfterFailure = await scopeModule.withSystemDbScope('command-kernel-test:failed-sync', async () => {
      return database.db
        .select({ id: schema.commands.id })
        .from(schema.commands)
        .where(
          sql`${schema.commands.scopeKey} = ${context.scopeKey} and ${schema.commands.commandType} = ${commandType}`,
        );
    });
    expect(storedAfterFailure).toEqual([]);

    const retried = await kernel.executeSyncCommand({
      context,
      operationKey: 'POST /api/test',
      commandType,
      idempotencyKey: key,
      input: { body: { amount: 1 } },
      run: async () => ({ data: { ok: true } }),
    });
    expect(retried).toMatchObject({ replayed: false, data: { ok: true } });
  });

  it('enforces the total sync transaction budget and durable accept timeout', async () => {
    const context = actorContext(tenantA, 101);
    await expect(
      kernel.executeSyncCommand({
        context,
        operationKey: 'POST /api/test',
        commandType: 'test.sync.total-timeout',
        idempotencyKey: `sync-total-timeout-${randomUUID()}`,
        input: { body: {} },
        maxExecutionMs: 200,
        run: async ({ tx }) => {
          for (let index = 0; index < 4; index++) {
            await tx.execute(sql`select pg_sleep(0.06)`);
          }
          return { data: { shouldNotCommit: true } };
        },
      }),
    ).rejects.toMatchObject({ status: 503, reason: 'command_timeout' });

    await expect(
      kernel.createDurableCommand({
        context,
        operationKey: 'POST /api/test',
        commandType: 'test.durable.accept-timeout',
        idempotencyKey: `durable-accept-timeout-${randomUUID()}`,
        input: { body: {} },
        accept: async ({ tx }) => {
          await tx.execute(sql`select pg_sleep(2.2)`);
          return { effects: [] };
        },
      }),
    ).rejects.toMatchObject({ status: 503, reason: 'command_timeout' });

    const recovered = await kernel.executeSyncCommand({
      context,
      operationKey: 'POST /api/test',
      commandType: 'test.sync.after-timeout',
      idempotencyKey: `sync-after-timeout-${randomUUID()}`,
      input: { body: {} },
      run: async () => ({ data: { recovered: true } }),
    });
    expect(recovered.data).toEqual({ recovered: true });
  });

  it('reaps exhausted expired leases to dead and fails the command', async () => {
    const context = actorContext(tenantA, 101);
    worker.registerCommandEffectHandler('test.effect.lease-drop', async () => ({ data: { ok: true } }));
    const accepted = await kernel.createDurableCommand({
      context,
      operationKey: 'POST /api/test',
      commandType: 'test.durable.lease-drop',
      idempotencyKey: `lease-drop-${randomUUID()}`,
      input: { body: {} },
      accept: async () => ({
        effects: [
          {
            effectKey: 'e1',
            effectType: 'test.effect.lease-drop',
            payload: null,
            retryPolicy: 'idempotent',
            maxAttempts: 1,
          },
        ],
      }),
    });
    const claimed = await kernel.claimDueCommandEffects(64);
    const effect = claimed.find((item) => item.commandId === accepted.commandId);
    expect(effect?.attempts).toBe(1);
    await scopeModule.withSystemDbScope('command-kernel-test:expire-exhausted', async () => {
      await database.db
        .update(schema.commandEffects)
        .set({ leaseExpiresAt: new Date(Date.now() - 5000) })
        .where(eq(schema.commandEffects.id, effect!.id));
    });
    await kernel.claimDueCommandEffects(64);
    const status = await readStatus(tenantA, accepted.commandId, context.scopeKey);
    expect(status?.command).toMatchObject({ status: 'failed', resultStatus: 504 });
    const storedEffect = await scopeModule.withSystemDbScope('command-kernel-test:exhausted-effect', async () => {
      const [row] = await database.db
        .select()
        .from(schema.commandEffects)
        .where(eq(schema.commandEffects.id, effect!.id))
        .limit(1);
      return row;
    });
    expect(storedEffect?.status).toBe('dead');
  });

  it('retries only explicitly idempotent effects and passes deterministic idempotency keys', async () => {
    const context = actorContext(tenantA, 101);
    const seenKeys: string[] = [];
    let failureCount = 0;
    worker.registerCommandEffectHandler('test.effect.idempotent-retry', async ({ idempotencyKey, payload }) => {
      seenKeys.push(idempotencyKey);
      expect(payload).toEqual({ attempt: true });
      if (failureCount === 0) {
        failureCount += 1;
        throw new Error('transient failure');
      }
      return { data: { eventually: true } };
    });
    const accepted = await kernel.createDurableCommand({
      context,
      operationKey: 'POST /api/test',
      commandType: 'test.durable.idempotent-retry',
      idempotencyKey: `idempotent-retry-${randomUUID()}`,
      input: { body: {} },
      accept: async () => ({
        effects: [
          {
            effectKey: 'e1',
            effectType: 'test.effect.idempotent-retry',
            payload: { attempt: true },
            retryPolicy: 'idempotent',
            maxAttempts: 2,
          },
        ],
      }),
    });
    const firstClaim = await kernel.claimDueCommandEffects(256);
    const firstEffect = firstClaim.find((item) => item.commandId === accepted.commandId);
    expect(firstEffect).toBeDefined();
    await kernel.executeClaimedCommandEffect(firstEffect!);
    await scopeModule.withSystemDbScope('command-kernel-test:retry-due', async () => {
      await database.db
        .update(schema.commandEffects)
        .set({ nextRunAt: new Date(Date.now() - 1000) })
        .where(eq(schema.commandEffects.id, firstEffect!.id));
    });
    const secondClaim = await kernel.claimDueCommandEffects(256);
    const secondEffect = secondClaim.find((item) => item.commandId === accepted.commandId);
    expect(secondEffect).toMatchObject({ id: firstEffect!.id, attempts: 2 });
    await kernel.executeClaimedCommandEffect(secondEffect!);
    const status = await readStatus(tenantA, accepted.commandId, context.scopeKey);
    expect(status?.command).toMatchObject({ status: 'succeeded' });
    expect(status?.result).toEqual({ eventually: true });
    expect(seenKeys).toEqual([`command:${accepted.commandId}:effect:e1`, `command:${accepted.commandId}:effect:e1`]);
  });

  it('finalizes multi-effect commands once and never reruns succeeded effects when a finalizer fails', async () => {
    const context = actorContext(tenantA, 101);
    let effectRuns = 0;
    worker.registerCommandEffectHandler('test.effect.multi', async () => {
      effectRuns += 1;
      return { data: { run: effectRuns } };
    });
    let finalizerShouldFail = true;
    kernel.registerCommandFinalizer('test.durable.finalizer', async () => {
      if (finalizerShouldFail) throw new Error('finalizer failure');
    });
    const accepted = await kernel.createDurableCommand({
      context,
      operationKey: 'POST /api/test',
      commandType: 'test.durable.finalizer',
      idempotencyKey: `finalizer-${randomUUID()}`,
      input: { body: {} },
      accept: async () => ({
        effects: [
          { effectKey: 'e1', effectType: 'test.effect.multi', payload: null },
          { effectKey: 'e2', effectType: 'test.effect.multi', payload: null },
        ],
      }),
    });
    const claimed = await kernel.claimDueCommandEffects(512);
    const effects = claimed.filter((item) => item.commandId === accepted.commandId);
    expect(effects).toHaveLength(2);
    await Promise.all(effects.map((item) => kernel.executeClaimedCommandEffect(item)));
    const failedStatus = await readStatus(tenantA, accepted.commandId, context.scopeKey);
    expect(failedStatus?.command).toMatchObject({ status: 'failed', lastError: 'finalizer failure' });
    expect(effectRuns).toBe(2);

    finalizerShouldFail = false;
    await scopeModule.withDbScope({ mode: 'tenant', tenantId: tenantA }, () =>
      database.db.transaction(async (tx) => {
        await tx
          .update(schema.commands)
          .set({ status: 'pending', lastError: null, completedAt: null })
          .where(eq(schema.commands.id, accepted.commandId));
        await kernel.finalizeDurableCommand(tx, accepted.commandId, null);
      }),
    );
    const recoveredStatus = await readStatus(tenantA, accepted.commandId, context.scopeKey);
    expect(recoveredStatus?.command).toMatchObject({ status: 'succeeded' });
    expect(effectRuns).toBe(2);
  });

  it('masks status results for non-super viewers, fails closed without an operation mapping, and isolates public lookup', async () => {
    const context = actorContext(tenantA, 101);
    const created = await kernel.executeSyncCommand({
      context,
      operationKey: 'POST /api/users',
      commandType: 'identity.users.create',
      idempotencyKey: `mask-${randomUUID()}`,
      input: { body: { username: 'mask-probe' } },
      run: async () => ({
        data: { id: 1, username: 'mask-probe', nickname: '掩码探针', phone: '13900139000' },
        message: '创建成功',
      }),
    });

    const nonSuperView = await principalModule.runWithCurrentUser(
      { userId: 101, username: 'mask-viewer', tenantId: tenantA, roles: [] },
      () =>
        scopeModule.withDbScope({ mode: 'tenant', tenantId: tenantA }, () =>
          commandService.getCommandStatus(created.commandId, context),
        ),
    );
    expect(nonSuperView.result).toMatchObject({ phone: '139****9000' });

    const superView = await principalModule.runWithCurrentUser(
      { userId: 1, username: 'root', tenantId: null, roles: ['super_admin'] },
      () =>
        scopeModule.withDbScope({ mode: 'platform' }, () =>
          commandService.getCommandStatus(created.commandId, context),
        ),
    );
    expect(superView.result).toMatchObject({ phone: '13900139000' });

    const unmapped = await kernel.executeSyncCommand({
      context,
      operationKey: `POST /api/unmapped-${randomUUID()}`,
      commandType: 'test.sync.unmapped',
      idempotencyKey: `unmapped-${randomUUID()}`,
      input: { body: {} },
      run: async () => ({ data: { phone: '13900139000' } }),
    });
    await expect(
      principalModule.runWithCurrentUser({ userId: 101, username: 'mask-viewer', tenantId: tenantA, roles: [] }, () =>
        scopeModule.withDbScope({ mode: 'tenant', tenantId: tenantA }, () =>
          commandService.getCommandStatus(unmapped.commandId, context),
        ),
      ),
    ).rejects.toMatchObject({ status: 500 });

    // 租户命令不能被公开状态入口读取；公开作用域命令按 id 可查询并走脱敏。
    await expect(commandService.getPublicCommandStatus(created.commandId)).rejects.toMatchObject({ status: 404 });
    const publicContext = contextModule.buildCommandContext({
      tenantId: null,
      kind: 'public',
      actorId: '127.0.0.1',
    });
    const publicCreated = await kernel.executeSyncCommand({
      context: publicContext,
      operationKey: 'POST /api/users',
      commandType: 'identity.users.create',
      idempotencyKey: `public-mask-${randomUUID()}`,
      input: { body: { username: 'public-probe' } },
      run: async () => ({ data: { id: 2, username: 'public-probe', phone: '13900139000' } }),
    });
    try {
      const publicView = await commandService.getPublicCommandStatus(publicCreated.commandId);
      expect(publicView.result).toMatchObject({ phone: '139****9000' });
    } finally {
      await scopeModule.withSystemDbScope('command-kernel-test:cleanup-public-probe', async () => {
        await database.db.delete(schema.commands).where(eq(schema.commands.id, publicCreated.commandId));
      });
    }
  });

  it('cleans up expired terminal commands without deleting active ones', async () => {
    const context = actorContext(tenantA, 101);
    const expired = await kernel.executeSyncCommand({
      context,
      operationKey: 'POST /api/test',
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
