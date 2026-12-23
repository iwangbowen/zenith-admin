import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { cmsDeliveryStates, cmsDeployments, cmsSiteGenerations, cmsSites } from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { isPgError } from '../../lib/db-errors';
import { readCmsGenerationChain, type CmsGenerationChain } from './cms-generation-layers';
import type { CmsDeliverySnapshot } from './cms-generation-context';

export class CmsGenerationReadUnavailable extends HTTPException {
  constructor() {
    super(409, { message: '部署存储正在切换或已经回收，请刷新后重试' });
  }
}

/** Paired with the exclusive generation lock used by the builder and storage reclaimer. */
export async function pinCmsGenerationRead(tx: DbTransaction, generationId: number): Promise<CmsGenerationChain> {
  if (!Number.isSafeInteger(generationId) || generationId <= 0) throw new CmsGenerationReadUnavailable();
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('cms-generation-build'),${generationId})`);
  // 可重复读快照可能在并发 DROP 后保留过期目录数据：先解析并锁住真实 relation 再设
  // search_path，缺失的 generation 不得静默回落到 public 工作表；加锁失败即中止本次快照，
  // 由调用方带新指针重试整个事务。
  const chain = await readCmsGenerationChain(tx, generationId);
  if (!chain.storageAvailable) throw new CmsGenerationReadUnavailable();
  const projections = chain.schemas.map(
    (schema, index) =>
      sql`${sql.identifier(schema)}.${sql.identifier(index === 0 && chain.contentOnly ? 'cms_content_projection' : 'cms_site_projection')}`,
  );
  try {
    await tx.execute(sql`lock table ${sql.join(projections, sql`, `)} in access share mode`);
  } catch (error) {
    if (isPgError(error, '42P01') || isPgError(error, '3F000')) throw new CmsGenerationReadUnavailable();
    throw error;
  }
  return chain;
}

type PinnedCmsGeneration = { id: number; chain: CmsGenerationChain };

/** Retry the entire snapshot when a previously selected public generation has just been reclaimed. */
export async function readCmsGenerationSnapshot<T>(
  siteId: number,
  fn: (tx: DbTransaction, generation: PinnedCmsGeneration | null, delivery: CmsDeliverySnapshot) => Promise<T>,
  executor: DbExecutor = db,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await executor.transaction(
        async (tx) => {
          const [snapshot] = await tx
            .select({
              generationId: cmsSiteGenerations.activeGenerationId,
              releaseId: cmsDeployments.releaseId,
              capturedVisibilityEpoch: cmsDeployments.visibilityEpoch,
              visibilityEpoch: cmsDeliveryStates.visibilityEpoch,
            })
            .from(cmsSites)
            .leftJoin(cmsSiteGenerations, eq(cmsSiteGenerations.siteId, cmsSites.id))
            .leftJoin(
              cmsDeployments,
              and(eq(cmsDeployments.id, cmsSiteGenerations.activeGenerationId), eq(cmsDeployments.siteId, cmsSites.id)),
            )
            .leftJoin(cmsDeliveryStates, eq(cmsDeliveryStates.siteId, cmsSites.id))
            .where(eq(cmsSites.id, siteId))
            .limit(1);
          const generationId = snapshot?.generationId ?? null;
          const visibilityEpoch = snapshot?.visibilityEpoch ?? 0;
          if (generationId === null)
            return fn(tx, null, { generationId, releaseId: null, capturedVisibilityEpoch: null, visibilityEpoch });

          const chain = await pinCmsGenerationRead(tx, generationId);
          const deployment = requireRow(snapshot?.releaseId == null ? undefined : snapshot, '公开部署不存在');
          return fn(
            tx,
            { id: generationId, chain },
            {
              generationId,
              releaseId: deployment.releaseId,
              capturedVisibilityEpoch: deployment.capturedVisibilityEpoch,
              visibilityEpoch,
            },
          );
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    } catch (error) {
      if (!(error instanceof CmsGenerationReadUnavailable) || attempt >= 2) throw error;
    }
  }
}
