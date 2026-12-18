import { eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { cmsDeploymentStorage, cmsSiteGenerations } from '../../db/schema';
import { isPgError } from '../../lib/db-errors';
import { cmsGenerationSchemaName, readCmsGenerationChain } from './cms-generation-layers';

export class CmsGenerationReadUnavailable extends HTTPException {
  constructor() { super(409, { message: '部署存储正在切换或已经回收，请刷新后重试' }); }
}

/** Paired with the exclusive generation lock used by the builder and storage reclaimer. */
export async function pinCmsGenerationRead(tx: DbTransaction, generationId: number): Promise<void> {
  if (!Number.isSafeInteger(generationId) || generationId <= 0) throw new CmsGenerationReadUnavailable();
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('cms-generation-build'),${generationId})`);
  // 可重复读快照可能在并发 DROP 后保留过期目录数据：先解析并锁住真实 relation 再设
  // search_path，缺失的 generation 不得静默回落到 public 工作表；加锁失败即中止本次快照，
  // 由调用方带新指针重试整个事务。
  const chain = await readCmsGenerationChain(tx, generationId);
  try {
    await tx.execute(sql`lock table ${sql.identifier(cmsGenerationSchemaName(generationId))}.${sql.identifier(chain.contentOnly ? 'cms_content_projection' : 'cms_site_projection')} in access share mode`);
    for (const ancestorId of chain.configGenerationIds) {
      await tx.execute(sql`lock table ${sql.identifier(cmsGenerationSchemaName(ancestorId))}.cms_site_projection in access share mode`);
    }
  } catch (error) {
    if (isPgError(error, '42P01') || isPgError(error, '3F000')) throw new CmsGenerationReadUnavailable();
    throw error;
  }
  for (const candidateId of [generationId, ...chain.configGenerationIds]) {
    const [storage] = await tx.select({ state: cmsDeploymentStorage.storageState }).from(cmsDeploymentStorage).where(eq(cmsDeploymentStorage.deploymentId, candidateId)).limit(1);
    if (storage && storage.state !== 'available') throw new CmsGenerationReadUnavailable();
  }
}

/** Retry the entire snapshot when a previously selected public generation has just been reclaimed. */
export async function readCmsGenerationSnapshot<T>(siteId: number, fn: (tx: DbTransaction, generationId: number | null) => Promise<T>, executor: DbExecutor = db): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await executor.transaction(async tx => {
        const [pointer] = await tx.select({ id: cmsSiteGenerations.activeGenerationId }).from(cmsSiteGenerations).where(eq(cmsSiteGenerations.siteId, siteId)).limit(1);
        const generationId = pointer?.id ?? null;
        if (generationId) await pinCmsGenerationRead(tx, generationId);
        return fn(tx, generationId);
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } catch (error) {
      if (!(error instanceof CmsGenerationReadUnavailable) || attempt >= 2) throw error;
    }
  }
}
