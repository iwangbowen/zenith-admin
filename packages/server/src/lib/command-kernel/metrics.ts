import { sql } from 'drizzle-orm';
import { db } from '../../db';
import { withSystemDbScope } from '../../db/scope';

type CommandMode = 'sync' | 'durable';

interface DurationStat {
  count: number;
  sum: number;
  max: number;
}

const state = {
  totals: new Map<string, number>(),
  replayed: 0,
  conflict: 0,
  inProgressRejected: 0,
  timeout: 0,
  cleanupDeleted: 0,
  syncDurations: new Map<string, DurationStat>(),
  effects: new Map<string, number>(),
};

export function recordCommandOutcome(input: {
  commandType: string;
  mode: CommandMode;
  status: string;
  replayed: boolean;
  durationMs: number;
}): void {
  const key = `${input.commandType}|${input.mode}|${input.status}`;
  state.totals.set(key, (state.totals.get(key) ?? 0) + 1);
  if (input.replayed) state.replayed += 1;
  if (input.mode === 'sync') {
    const current = state.syncDurations.get(input.commandType) ?? { count: 0, sum: 0, max: 0 };
    current.count += 1;
    current.sum += Math.max(0, input.durationMs);
    current.max = Math.max(current.max, input.durationMs);
    state.syncDurations.set(input.commandType, current);
  }
}

export function recordCommandRejection(reason: string): void {
  if (reason === 'idempotency_key_conflict') state.conflict += 1;
  else if (reason === 'idempotency_in_progress') state.inProgressRejected += 1;
  else if (reason === 'command_timeout') state.timeout += 1;
}

export function recordCommandEffectOutcome(status: string): void {
  state.effects.set(status, (state.effects.get(status) ?? 0) + 1);
}

export function recordCommandCleanupDeleted(count: number): void {
  if (count > 0) state.cleanupDeleted += count;
}

export function getCommandMetricsSnapshot() {
  return {
    totals: [...state.totals.entries()].map(([key, total]) => {
      const [type = 'unknown', mode = 'unknown', status = 'unknown'] = key.split('|');
      return { type, mode, status, total };
    }),
    replayed: state.replayed,
    conflict: state.conflict,
    inProgressRejected: state.inProgressRejected,
    timeout: state.timeout,
    cleanupDeleted: state.cleanupDeleted,
    syncDurations: [...state.syncDurations.entries()].map(([type, stat]) => ({ type, ...stat })),
    effects: [...state.effects.entries()].map(([status, total]) => ({ status, total })),
  };
}

export interface CommandRuntimeStatus {
  active: number;
  oldestActiveSeconds: number | null;
  effectPending: number;
  effectDead: number;
}

export async function getCommandRuntimeStatus(): Promise<CommandRuntimeStatus> {
  return withSystemDbScope('command-kernel:metrics', async () => {
    const result = await db.execute<{
      active: number;
      oldest: number | null;
      pending: number;
      dead: number;
    }>(sql`
      select
        (select count(*)::int from commands where status in ('pending', 'running')) as active,
        (select extract(epoch from now() - min(created_at))::double precision
           from commands where status in ('pending', 'running')) as oldest,
        (select count(*)::int from command_effects where status in ('pending', 'leased')) as pending,
        (select count(*)::int from command_effects where status = 'dead') as dead
    `);
    const row = [...result][0];
    return {
      active: Number(row?.active ?? 0),
      oldestActiveSeconds: row?.oldest === null || row?.oldest === undefined ? null : Number(row.oldest),
      effectPending: Number(row?.pending ?? 0),
      effectDead: Number(row?.dead ?? 0),
    };
  });
}
