import { createHash } from 'node:crypto';
import { desc, eq, inArray, like, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { BodyOf, OutputOf, QueryOutputOf } from '@zenith/shared/core';
import {
  CMS_DEFAULT_DEPLOYMENT_RETENTION,
  cmsDeploymentRetentionContract,
  cmsDeploymentRetentionDecisions,
  cmsTaskDeploymentReferences,
  isCmsPendingCandidate,
  type CmsDeploymentCapacityRow,
  type CmsDeploymentRetentionPolicy,
} from '@zenith/shared/cms';
import { db, readSnapshot } from '../../db';
import type { DbExecutor } from '../../db/types';
import {
  asyncTasks,
  cmsDeployments,
  cmsDeploymentStorage,
  cmsDeploymentRetentionPolicies,
  cmsReleases,
  cmsSiteGenerations,
} from '../../db/schema';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { requireRow } from '../../lib/db-assert';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { assertSiteAccess, ensureCmsSiteExists } from './cms-sites.service';
import { assertAllCmsSiteChannelsAccess } from './cms-channels.service';
import { acquireCmsSitePublishLock } from './cms-site-publish-lock.service';
import { assertNoExternalCmsSchemaDependencies } from './cms-deployment-storage-state';

export const CMS_DEPLOYMENT_CLEANUP_TASK = 'cms-deployment-cleanup';
export const CMS_DEPLOYMENT_MEASURE_TASK = 'cms-deployment-measure';
export async function assertCmsDeploymentCapacityAccess(siteId: number) {
  await ensureCmsSiteExists(siteId);
  await assertSiteAccess(siteId);
  await assertAllCmsSiteChannelsAccess(siteId);
}

export async function readCmsDeploymentRetentionPolicy(
  siteId: number,
  executor: DbExecutor = db,
): Promise<CmsDeploymentRetentionPolicy> {
  const [policy] = await executor
    .select()
    .from(cmsDeploymentRetentionPolicies)
    .where(eq(cmsDeploymentRetentionPolicies.siteId, siteId))
    .limit(1);
  return {
    siteId,
    version: policy?.version ?? 0,
    retainCount: policy?.retainCount ?? CMS_DEFAULT_DEPLOYMENT_RETENTION.retainCount,
    retainDays: policy?.retainDays ?? CMS_DEFAULT_DEPLOYMENT_RETENTION.retainDays,
    failedRetainDays: policy?.failedRetainDays ?? CMS_DEFAULT_DEPLOYMENT_RETENTION.failedRetainDays,
    maxGenerations: policy?.maxGenerations ?? CMS_DEFAULT_DEPLOYMENT_RETENTION.maxGenerations,
    automatic: policy?.automatic ?? CMS_DEFAULT_DEPLOYMENT_RETENTION.automatic,
  };
}

export async function cmsDeploymentReferences(siteId: number, executor: DbExecutor = db) {
  const [pointer] = await executor
    .select()
    .from(cmsSiteGenerations)
    .where(eq(cmsSiteGenerations.siteId, siteId))
    .limit(1);
  const pending = await executor
    .select({ id: cmsReleases.id, base: cmsReleases.baseGenerationId })
    .from(cmsReleases)
    .where(
      buildWhere(
        eq(cmsReleases.siteId, siteId),
        inArray(cmsReleases.status, ['draft', 'building', 'ready', 'scheduled']),
      ),
    )
    .orderBy(cmsReleases.id);
  const tasks = await executor
    .select({ id: asyncTasks.id, taskType: asyncTasks.taskType, payload: asyncTasks.payload })
    .from(asyncTasks)
    .where(buildWhere(like(asyncTasks.taskType, 'cms-%'), inArray(asyncTasks.status, ['pending', 'running'])))
    .orderBy(asyncTasks.id);
  const references = new Map<number, string[]>();
  const protect = (id: number | null, reason: string) => {
    if (id) references.set(id, [...(references.get(id) ?? []), reason]);
  };
  protect(pointer?.activeGenerationId ?? null, '站点当前生效版本');
  for (const release of pending) protect(release.base, `发布单 #${release.id} 的构建基础`);
  const layered = await executor
    .select({
      id: cmsDeployments.id,
      configGenerationId: cmsDeployments.configGenerationId,
      status: cmsDeployments.status,
      storageState: cmsDeploymentStorage.storageState,
    })
    .from(cmsDeployments)
    .leftJoin(cmsDeploymentStorage, eq(cmsDeploymentStorage.deploymentId, cmsDeployments.id))
    .where(buildWhere(eq(cmsDeployments.siteId, siteId), sql`${cmsDeployments.configGenerationId} is not null`));
  // Stable generations can be flattened before an ancestor is purged; active builds and ready candidates still need their exact parent.
  for (const layer of layered)
    if (layer.storageState !== 'purged' && ['building', 'failed', 'ready'].includes(layer.status))
      protect(layer.configGenerationId, `待完成代次 #${layer.id} 复用的配置基线`);
  for (const task of tasks)
    if (![CMS_DEPLOYMENT_CLEANUP_TASK, CMS_DEPLOYMENT_MEASURE_TASK].includes(task.taskType)) {
      const ids = cmsTaskDeploymentReferences(task.payload);
      for (const id of ids) protect(id, `执行中的任务 #${task.id} 引用`);
      if (!ids.length && Number(task.payload.siteId) === siteId && /cdn|delivery|verif/iu.test(task.taskType)) {
        const generations = await executor
          .select({ id: cmsDeployments.id })
          .from(cmsDeployments)
          .where(eq(cmsDeployments.siteId, siteId));
        for (const generation of generations) protect(generation.id, `站点交付任务 #${task.id} 尚未完成`);
      }
    }
  return { references, tasks, activeGenerationId: pointer?.activeGenerationId ?? null };
}

/** Only compact identity/state facts are read across the site; manifests are never parsed in online queries. */
async function capacityContext(siteId: number, executor: DbExecutor, ownCleanupTaskId?: number) {
  const rows = await executor
    .select({
      id: cmsDeployments.id,
      status: cmsDeployments.status,
      releaseStatus: cmsReleases.status,
      releaseDeploymentId: cmsReleases.deploymentId,
      releaseBaseGenerationId: cmsReleases.baseGenerationId,
      createdAt: cmsDeployments.createdAt,
      updatedAt: cmsDeployments.updatedAt,
      activatedAt: cmsDeployments.activatedAt,
      pinned: cmsDeploymentStorage.pinned,
      storageState: cmsDeploymentStorage.storageState,
      cleanupTaskId: cmsDeploymentStorage.cleanupTaskId,
      version: cmsDeploymentStorage.version,
      measuredAt: cmsDeploymentStorage.measuredAt,
    })
    .from(cmsDeployments)
    .innerJoin(cmsReleases, eq(cmsReleases.id, cmsDeployments.releaseId))
    .leftJoin(cmsDeploymentStorage, eq(cmsDeploymentStorage.deploymentId, cmsDeployments.id))
    .where(eq(cmsDeployments.siteId, siteId))
    .orderBy(desc(cmsDeployments.id));
  const { references, tasks, activeGenerationId } = await cmsDeploymentReferences(siteId, executor);
  const policy = await readCmsDeploymentRetentionPolicy(siteId, executor);
  const facts = rows.map((row) => ({
    id: row.id,
    status: row.status,
    releaseStatus: row.releaseStatus,
    pinned: row.pinned ?? false,
    storageState: row.storageState ?? ('available' as const),
    pendingCandidate: isCmsPendingCandidate(
      row.id,
      {
        status: row.releaseStatus,
        deploymentId: row.releaseDeploymentId,
        baseGenerationId: row.releaseBaseGenerationId,
      },
      activeGenerationId,
    ),
    ageFrom: (row.status === 'failed' ? row.updatedAt : (row.activatedAt ?? row.createdAt)).toISOString(),
    protectedBy: [
      ...(references.get(row.id) ?? []),
      ...(row.cleanupTaskId &&
      row.cleanupTaskId !== ownCleanupTaskId &&
      tasks.some((task) => task.id === row.cleanupTaskId)
        ? [`回收任务 #${row.cleanupTaskId} 正在执行`]
        : []),
    ],
  }));
  return { rows, policy, decisions: cmsDeploymentRetentionDecisions(facts, policy) };
}
type CapacityContext = Awaited<ReturnType<typeof capacityContext>>;
/** Single decision source for previews, capacity rows and cleanup execution revalidation. */
export async function readCmsDeploymentRetentionDecisions(
  siteId: number,
  executor: DbExecutor = db,
  ownCleanupTaskId?: number,
): Promise<Map<number, string[]>> {
  return (await capacityContext(siteId, executor, ownCleanupTaskId)).decisions;
}
type CapacityPage = Pick<QueryOutputOf<typeof cmsDeploymentRetentionContract.list>, 'page' | 'pageSize'>;
async function capacityRows(
  siteId: number,
  executor: DbExecutor,
  context: CapacityContext,
  filter: { ids?: number[]; pagination?: CapacityPage } = {},
): Promise<CmsDeploymentCapacityRow[]> {
  if (filter.ids && !filter.ids.length) return [];
  const query = executor
    .select({
      deployment: {
        id: cmsDeployments.id,
        siteId: cmsDeployments.siteId,
        releaseId: cmsDeployments.releaseId,
        status: cmsDeployments.status,
        createdAt: cmsDeployments.createdAt,
        activatedAt: cmsDeployments.activatedAt,
      },
      releaseName: cmsReleases.name,
      releaseStatus: cmsReleases.status,
      storage: cmsDeploymentStorage,
    })
    .from(cmsDeployments)
    .innerJoin(cmsReleases, eq(cmsReleases.id, cmsDeployments.releaseId))
    .leftJoin(cmsDeploymentStorage, eq(cmsDeploymentStorage.deploymentId, cmsDeployments.id))
    .where(
      buildWhere(eq(cmsDeployments.siteId, siteId), filter.ids ? inArray(cmsDeployments.id, filter.ids) : undefined),
    )
    .orderBy(desc(cmsDeployments.id))
    .$dynamic();
  const rows = await (filter.pagination
    ? withPagination(query, filter.pagination.page, filter.pagination.pageSize)
    : query);
  return rows.map(({ deployment: item, storage, releaseName, releaseStatus }) => ({
    id: item.id,
    siteId,
    releaseId: item.releaseId,
    releaseName,
    releaseStatus,
    status: item.status,
    storageState: storage?.storageState ?? 'available',
    version: storage?.version ?? 0,
    pinned: storage?.pinned ?? false,
    pinReason: storage?.pinReason ?? null,
    schemaBytes: storage?.schemaBytes ?? null,
    fileBytes: storage?.fileBytes ?? null,
    fileCount: storage?.fileCount ?? null,
    measuredAt: formatNullableDateTime(storage?.measuredAt),
    schemaPurgedAt: formatNullableDateTime(storage?.schemaPurgedAt),
    filesPurgedAt: formatNullableDateTime(storage?.filesPurgedAt),
    purgedAt: formatNullableDateTime(storage?.purgedAt),
    cleanupTaskId: storage?.cleanupTaskId ?? null,
    error: storage?.error ?? null,
    createdAt: formatDateTime(item.createdAt),
    activatedAt: formatNullableDateTime(item.activatedAt),
    protectedReasons: context.decisions.get(item.id)!,
    eligible: context.decisions.get(item.id)!.length === 0,
  }));
}
export async function listCmsDeploymentCapacity(query: QueryOutputOf<typeof cmsDeploymentRetentionContract.list>) {
  await assertCmsDeploymentCapacityAccess(query.siteId);
  return readSnapshot(async (tx) => {
    const context = await capacityContext(query.siteId, tx);
    const total = await tx.$count(cmsDeployments, eq(cmsDeployments.siteId, query.siteId));
    return {
      list: await capacityRows(query.siteId, tx, context, { pagination: query }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  });
}
export async function getCmsDeploymentCapacitySummary(siteId: number) {
  await assertCmsDeploymentCapacityAccess(siteId);
  return readSnapshot(async (tx) => {
    const { rows, decisions, policy } = await capacityContext(siteId, tx);
    const [totals] = await tx
      .select({
        schemaBytes: sql<number>`coalesce(sum(${cmsDeploymentStorage.schemaBytes}),0)::double precision`,
        fileBytes: sql<number>`coalesce(sum(${cmsDeploymentStorage.fileBytes}),0)::double precision`,
      })
      .from(cmsDeploymentStorage)
      .innerJoin(cmsDeployments, eq(cmsDeployments.id, cmsDeploymentStorage.deploymentId))
      .where(buildWhere(eq(cmsDeployments.siteId, siteId), sql`${cmsDeploymentStorage.storageState}<>'purged'`));
    return {
      retained: rows.filter((row) => row.storageState !== 'purged').length,
      purged: rows.filter((row) => row.storageState === 'purged').length,
      protected: rows.filter((row) => decisions.get(row.id)!.length && row.storageState !== 'purged').length,
      eligible: rows.filter((row) => !decisions.get(row.id)!.length).length,
      schemaBytes: Number(totals.schemaBytes),
      fileBytes: Number(totals.fileBytes),
      unmeasured: rows.filter((row) => row.storageState !== 'purged' && !row.measuredAt).length,
      policy,
    };
  });
}
export async function saveCmsDeploymentRetentionPolicy(
  siteId: number,
  input: BodyOf<typeof cmsDeploymentRetentionContract.savePolicy>,
) {
  await assertCmsDeploymentCapacityAccess(siteId);
  await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, siteId);
    const current = await readCmsDeploymentRetentionPolicy(siteId, tx);
    if (current.version !== input.expectedVersion)
      throw new HTTPException(409, { message: '保留策略已变化，请刷新后重试' });
    const { expectedVersion, ...rules } = input;
    await tx
      .insert(cmsDeploymentRetentionPolicies)
      .values({ siteId, version: expectedVersion + 1, ...rules })
      .onConflictDoUpdate({
        target: cmsDeploymentRetentionPolicies.siteId,
        set: { ...rules, version: expectedVersion + 1, updatedAt: new Date() },
      });
  });
  return readCmsDeploymentRetentionPolicy(siteId);
}
export async function pinCmsDeployment(deploymentId: number, input: BodyOf<typeof cmsDeploymentRetentionContract.pin>) {
  const [deployment] = await db
    .select({ siteId: cmsDeployments.siteId })
    .from(cmsDeployments)
    .where(eq(cmsDeployments.id, deploymentId))
    .limit(1);
  const siteId = requireRow(deployment, '部署不存在').siteId;
  await assertCmsDeploymentCapacityAccess(siteId);
  await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, siteId);
    const [current] = await tx
      .select()
      .from(cmsDeploymentStorage)
      .where(eq(cmsDeploymentStorage.deploymentId, deploymentId))
      .for('update')
      .limit(1);
    if (current && current.storageState !== 'available')
      throw new HTTPException(409, { message: '回收已经开始或完成，不能再设为保留版本' });
    if ((current?.version ?? 0) !== input.expectedVersion)
      throw new HTTPException(409, { message: '部署保留标记已变化，请刷新后重试' });
    await tx
      .insert(cmsDeploymentStorage)
      .values({
        deploymentId,
        version: input.expectedVersion + 1,
        pinned: input.pinned,
        pinReason: input.pinned ? input.reason : null,
      })
      .onConflictDoUpdate({
        target: cmsDeploymentStorage.deploymentId,
        set: {
          version: input.expectedVersion + 1,
          pinned: input.pinned,
          pinReason: input.pinned ? input.reason : null,
          updatedAt: new Date(),
        },
      });
  });
  return readSnapshot(async (tx) =>
    requireRow(
      (await capacityRows(siteId, tx, await capacityContext(siteId, tx), { ids: [deploymentId] }))[0],
      '部署不存在',
    ),
  );
}
/** Read-only inventory of generation schemas that deployment retention cannot reach. */
export async function listCmsOrphanDeployments(
  executor: DbExecutor = db,
): Promise<OutputOf<typeof cmsDeploymentRetentionContract.orphans>> {
  const rows = await executor.execute<{ name: string; bytes: number }>(sql`
    SELECT n.nspname AS name, coalesce(sum(pg_total_relation_size(c.oid)), 0)::double precision AS bytes
    FROM pg_namespace n
    LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind IN ('r', 'm')
    WHERE n.nspname ~ '^cms_generation_[0-9]+(_build)?$'
    GROUP BY n.nspname ORDER BY n.nspname
  `);
  const parsed = rows.flatMap((row) => {
    const match = /^cms_generation_([1-9][0-9]*)(_build)?$/.exec(row.name);
    if (!match) return [];
    const generationId = Number(match[1]);
    return Number.isSafeInteger(generationId)
      ? [{ name: row.name, generationId, build: Boolean(match[2]), bytes: Number(row.bytes) }]
      : [];
  });
  const deployments = new Map<
    number,
    { siteId: number; status: string; releaseStatus: string; storageState: string }
  >();
  const ids = [...new Set(parsed.map((row) => row.generationId))];
  for (let index = 0; index < ids.length; index += 500) {
    const chunk = await executor
      .select({
        id: cmsDeployments.id,
        siteId: cmsDeployments.siteId,
        status: cmsDeployments.status,
        releaseStatus: cmsReleases.status,
        storageState: sql<string>`coalesce(${cmsDeploymentStorage.storageState}, 'available')`,
      })
      .from(cmsDeployments)
      .innerJoin(cmsReleases, eq(cmsReleases.id, cmsDeployments.releaseId))
      .leftJoin(cmsDeploymentStorage, eq(cmsDeploymentStorage.deploymentId, cmsDeployments.id))
      .where(inArray(cmsDeployments.id, ids.slice(index, index + 500)));
    for (const row of chunk) deployments.set(row.id, row);
  }
  const kindOrder = { orphan: 0, 'purged-residue': 1, 'stale-build': 2 } as const;
  type OrphanItem = OutputOf<typeof cmsDeploymentRetentionContract.orphans>['items'][number];
  const items: OrphanItem[] = [];
  for (const row of parsed) {
    const deployment = deployments.get(row.generationId);
    if (!deployment) {
      items.push({
        name: row.name,
        generationId: row.generationId,
        kind: 'orphan',
        siteId: null,
        bytes: row.bytes,
        reason: '不存在对应部署记录，可能由构建或预览异常中断产生',
      });
      continue;
    }
    if (deployment.storageState === 'purged') {
      items.push({
        name: row.name,
        generationId: row.generationId,
        kind: 'purged-residue',
        siteId: deployment.siteId,
        bytes: row.bytes,
        reason: `部署 #${row.generationId} 已标记回收，但 schema 仍存在`,
      });
      continue;
    }
    const resumableBuild =
      deployment.status === 'building' || (deployment.status === 'failed' && deployment.releaseStatus !== 'cancelled');
    if (row.build && !resumableBuild)
      items.push({
        name: row.name,
        generationId: row.generationId,
        kind: 'stale-build',
        siteId: deployment.siteId,
        bytes: row.bytes,
        reason: `部署状态为 ${deployment.status}（发布单 ${deployment.releaseStatus}），构建暂存 schema 未清理`,
      });
  }
  items.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.name.localeCompare(b.name));
  return { items, total: items.length, totalBytes: items.reduce((sum, item) => sum + item.bytes, 0) };
}
export async function cleanupCmsOrphanDeployments(
  input: BodyOf<typeof cmsDeploymentRetentionContract.cleanupOrphans>,
): Promise<OutputOf<typeof cmsDeploymentRetentionContract.orphans>> {
  const requested = [...new Set(input.names)];
  return db.transaction(async (tx) => {
    const report = await listCmsOrphanDeployments(tx);
    const current = new Map(report.items.map((item) => [item.name, item]));
    for (const name of requested) {
      const match = /^cms_generation_([1-9][0-9]*)(_build)?$/.exec(name);
      if (!match || !current.has(name)) throw new HTTPException(409, { message: `schema ${name} 不存在或当前受保护` });
      const generationId = Number(match[1]);
      const [lock] = await tx.execute<{ acquired: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtext('cms-generation-build'), ${generationId}) as acquired`,
      );
      if (!lock?.acquired) throw new HTTPException(409, { message: `schema ${name} 存在执行中的构建，暂不回收` });
      await assertNoExternalCmsSchemaDependencies(tx, [name]);
      await tx.execute(sql`drop schema ${sql.identifier(name)} cascade`);
    }
    return listCmsOrphanDeployments(tx);
  });
}
export async function previewCmsDeploymentCleanup(
  siteId: number,
  options?: { executor?: DbExecutor; skipAccess?: boolean },
) {
  if (!options?.skipAccess) await assertCmsDeploymentCapacityAccess(siteId);
  const read = async (executor: DbExecutor) => {
    const context = await capacityContext(siteId, executor);
    const candidateIds = context.rows.filter((row) => !context.decisions.get(row.id)!.length).map((row) => row.id);
    const candidates = await capacityRows(siteId, executor, context, { ids: candidateIds.slice(0, 1000) });
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          siteId,
          policy: context.policy,
          rows: context.rows.map((row) => ({
            id: row.id,
            version: row.version ?? 0,
            storageState: row.storageState ?? 'available',
            reasons: context.decisions.get(row.id),
          })),
        }),
      )
      .digest('hex');
    return {
      fingerprint,
      candidates,
      totalCandidates: candidateIds.length,
      bytes: candidates.reduce((sum, row) => sum + (row.schemaBytes ?? 0) + (row.fileBytes ?? 0), 0),
      unmeasured: candidates.filter((row) => !row.measuredAt).length,
      protectedCount: context.rows.filter(
        (row) => context.decisions.get(row.id)!.length && row.storageState !== 'purged',
      ).length,
    };
  };
  return options?.executor ? read(options.executor) : readSnapshot(read);
}
