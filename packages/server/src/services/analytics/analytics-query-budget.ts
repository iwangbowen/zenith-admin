import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { readSnapshot, withDbExecutor } from '../../db';
import { config } from '../../config';
import { currentUser } from '../../lib/context';
import { getTenantScopeId } from '../../lib/tenant';

const activeByScope = new Map<number | string, number>();
const maxQueries = Math.max(2, Math.min(8, Math.floor(config.database.maxConnections / 3)));
let active = 0;

/** Keep scans off the write pool's remaining connections and release their snapshot on SQL timeout. */
export async function runAnalyticsQuery<T>(query: () => Promise<T>): Promise<T> {
  const scope = getTenantScopeId(currentUser());
  const key = scope === undefined ? 'all' : (scope ?? 0);
  const running = activeByScope.get(key) ?? 0;
  if (active >= maxQueries || running >= Math.min(3, maxQueries)) {
    throw new HTTPException(429, { message: '当前分析查询过多，请稍后重试' });
  }
  active += 1;
  activeByScope.set(key, running + 1);
  try {
    return await readSnapshot(async (tx) => {
      await tx.execute(sql`set local statement_timeout = '8s'`);
      await tx.execute(sql`set local lock_timeout = '2s'`);
      // 分析报表的 UV / 留存聚合会在大时间窗内做去重排序；默认 4MB 会落盘。
      // 32MB 只作用于当前只读快照事务，配合日 UV 的哈希聚合可避免临时文件。
      await tx.execute(sql`set local work_mem = '32MB'`);
      return withDbExecutor(tx, query);
    });
  } catch (error) {
    const pgError = error as { code?: string; cause?: { code?: string } };
    if (['57014', '55P03'].includes(pgError.cause?.code ?? pgError.code ?? '')) {
      throw new HTTPException(503, { message: '分析查询超时，请缩短日期范围或增加筛选条件' });
    }
    throw error;
  } finally {
    active -= 1;
    const remaining = (activeByScope.get(key) ?? 1) - 1;
    if (remaining) activeByScope.set(key, remaining);
    else activeByScope.delete(key);
  }
}
