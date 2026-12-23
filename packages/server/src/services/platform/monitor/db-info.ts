/** 数据库信息与慢查询（原 monitor.service.ts）。 */
import { sql } from 'drizzle-orm';
import { db } from '../../../db';
import logger from '../../../lib/logger';
import { cache, fresh } from './monitor-cache';
import type { DbConnectionStateBreakdown, DbSlowQuery, DbInfo } from './types';

// ─── 数据库 ────────────────────────────────────────────────────────────
export async function getDbInfo(): Promise<DbInfo | null> {
  const cached = fresh(cache.db);
  if (cached !== undefined) return cached;
  try {
    const [meta, stateRows, tableRow, statRow] = await Promise.all([
      db.execute(sql`
        SELECT pg_database_size(current_database()) AS size,
               current_database() AS name
      `),
      db.execute(sql`
        SELECT state, count(*)::int AS c
        FROM pg_stat_activity
        WHERE datname = current_database()
        GROUP BY state
      `),
      db.execute(sql`
        SELECT count(*)::int AS count
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      `),
      db.execute(sql`
        SELECT blks_hit::bigint AS blks_hit,
               blks_read::bigint AS blks_read,
               xact_commit::bigint AS xact_commit,
               xact_rollback::bigint AS xact_rollback,
               deadlocks::bigint AS deadlocks,
               temp_bytes::bigint AS temp_bytes
        FROM pg_stat_database
        WHERE datname = current_database()
      `),
    ]);

    const states: DbConnectionStateBreakdown = { active: 0, idle: 0, idleInTransaction: 0, other: 0 };
    let totalConn = 0;
    for (const row of stateRows as unknown as Array<{ state: string | null; c: number | string }>) {
      const c = Number(row.c);
      totalConn += c;
      switch (row.state) {
        case 'active':
          states.active += c;
          break;
        case 'idle':
          states.idle += c;
          break;
        case 'idle in transaction':
        case 'idle in transaction (aborted)':
          states.idleInTransaction += c;
          break;
        default:
          states.other += c;
          break;
      }
    }

    const m = (meta as unknown as Array<{ size: string | number; name: string }>)[0];
    const t = (tableRow as unknown as Array<{ count: string | number }>)[0];
    const s = (statRow as unknown as Array<Record<string, string | number>>)[0] ?? {};
    const blksHit = Number(s.blks_hit ?? 0);
    const blksRead = Number(s.blks_read ?? 0);
    const totalBlks = blksHit + blksRead;

    const slowQueries = await getSlowQueries();
    const value: DbInfo = {
      name: m?.name ?? 'Unknown',
      size: Number(m?.size ?? 0),
      activeConnections: states.active,
      totalConnections: totalConn,
      tableCount: Number(t?.count ?? 0),
      connectionStates: states,
      cacheHit: {
        blksHit,
        blksRead,
        ratio: totalBlks > 0 ? Math.round((blksHit / totalBlks) * 10000) / 100 : 0,
      },
      transactions: {
        commit: Number(s.xact_commit ?? 0),
        rollback: Number(s.xact_rollback ?? 0),
        deadlocks: Number(s.deadlocks ?? 0),
        tempBytes: Number(s.temp_bytes ?? 0),
      },
      slowQueries,
      slowQueriesAvailable: slowQueries !== null,
    };
    cache.db = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn('[monitor] getDbInfo failed', { err: String(err) });
    cache.db = { at: Date.now(), value: null };
    return null;
  }
}

/**
 * 慢查询 Top 5（依赖 pg_stat_statements 扩展）。
 * 未安装扩展时返回 null（前端展示「需启用 pg_stat_statements 扩展」）。
 */
async function getSlowQueries(): Promise<DbSlowQuery[] | null> {
  try {
    const rows = (await db.execute(sql`
      SELECT query,
             calls::bigint AS calls,
             mean_exec_time::float AS mean_ms,
             total_exec_time::float AS total_ms
      FROM pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      ORDER BY mean_exec_time DESC
      LIMIT 5
    `)) as unknown as Array<{
      query: string;
      calls: number | string;
      mean_ms: number | string;
      total_ms: number | string;
    }>;
    return rows.map((r) => ({
      query: typeof r.query === 'string' ? r.query.slice(0, 500) : String(r.query),
      calls: Number(r.calls ?? 0),
      meanMs: Math.round(Number(r.mean_ms ?? 0) * 100) / 100,
      totalMs: Math.round(Number(r.total_ms ?? 0) * 100) / 100,
    }));
  } catch {
    return null;
  }
}
