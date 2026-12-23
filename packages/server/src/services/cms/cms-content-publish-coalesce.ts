import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { asyncTasks, cmsDeployments, cmsReleases } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { nullableEq } from '../../lib/where-helpers';
import { isCmsRevisionAssetVisible } from './cms-asset-rights.service';
import { loadCmsPublishableRevision } from './cms-content-revisions.service';

/** Short burst-coalescing window for immediate content-only publications. */
export const CMS_CONTENT_PUBLISH_COALESCE_MS = 2000;

/**
 * Move approved revisions from a delayed, not-yet-claimed content release into the new release input,
 * retiring the old unbuilt release/deployment in the caller's transaction. Locking the pending task row
 * makes task claim and coalescing mutually exclusive.
 */
export async function coalesceCmsContentReleaseInput(
  tx: DbTransaction,
  input: { siteId: number; baseGenerationId: number | null; revisionIds: readonly number[] },
): Promise<number[] | null> {
  if (!input.revisionIds.length) return null;
  const pendingTasks = await tx
    .select({ id: asyncTasks.id, payload: asyncTasks.payload })
    .from(asyncTasks)
    .where(
      and(
        eq(asyncTasks.taskType, 'cms-release-build'),
        eq(asyncTasks.status, 'pending'),
        eq(asyncTasks.attempts, 0),
        sql`${asyncTasks.payload}->>'siteId' = ${String(input.siteId)}`,
      ),
    )
    .orderBy(desc(asyncTasks.id))
    .limit(20)
    .for('update');
  for (const task of pendingTasks) {
    const releaseId = Number(task.payload.releaseId);
    const deploymentId = Number(task.payload.deploymentId);
    if (!Number.isSafeInteger(releaseId) || !Number.isSafeInteger(deploymentId)) continue;
    const [release] = await tx
      .select()
      .from(cmsReleases)
      .where(
        and(
          eq(cmsReleases.id, releaseId),
          eq(cmsReleases.siteId, input.siteId),
          eq(cmsReleases.source, 'content'),
          eq(cmsReleases.status, 'building'),
          eq(cmsReleases.autoActivate, true),
          isNull(cmsReleases.activateAt),
          nullableEq(cmsReleases.baseGenerationId, input.baseGenerationId),
          eq(cmsReleases.deploymentId, deploymentId),
          sql`jsonb_array_length(${cmsReleases.configurationItems}) = 0`,
        ),
      )
      .limit(1)
      .for('update');
    if (!release) continue;
    const [deployment] = await tx
      .select({ id: cmsDeployments.id, buildPlan: cmsDeployments.buildPlan })
      .from(cmsDeployments)
      .where(
        and(
          eq(cmsDeployments.id, deploymentId),
          eq(cmsDeployments.releaseId, releaseId),
          eq(cmsDeployments.status, 'building'),
        ),
      )
      .limit(1);
    if (!deployment || deployment.buildPlan?.frozenAt) continue;
    const merged = new Map<number, number>();
    for (const item of release.items) {
      if (item.action !== 'publish' || !item.revisionId) continue;
      const revision = await loadCmsPublishableRevision(tx, item.revisionId);
      merged.set(revision.contentId, revision.id);
    }
    for (const revisionId of input.revisionIds) {
      const revision = await loadCmsPublishableRevision(tx, revisionId);
      if (revision.siteId !== input.siteId) throw new HTTPException(400, { message: '发布单修订必须属于同一站点' });
      if (!(await isCmsRevisionAssetVisible(revision.snapshot, tx)))
        throw new HTTPException(409, { message: '发布修订包含已撤权或授权过期的素材' });
      merged.set(revision.contentId, revision.id);
    }
    if (merged.size > 1000) continue;
    await tx
      .update(cmsReleases)
      .set({ status: 'cancelled', error: '短时发布窗口内已合并到后续发布单', deploymentId: null })
      .where(eq(cmsReleases.id, releaseId));
    await tx.delete(cmsDeployments).where(eq(cmsDeployments.id, deploymentId));
    return [...merged.values()];
  }
  return null;
}
