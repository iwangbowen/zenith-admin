import { syncCmsCollectionState } from './cms-collection-state';
import { inspectCmsReleaseReadiness } from './cms-release-readiness.service';
import { cmsReleaseBlockingMessage } from '@zenith/shared/cms';
import { recordCmsEditorialActivation } from './cms-editorial-outcomes.service';
import { and, asc, desc, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  cmsDeploymentSchema,
  cmsReleaseActivationSchema,
  cmsReleaseContract,
  cmsReleaseSchema,
  type CreateCmsReleaseInput,
  type CmsRelease,
} from '@zenith/shared/cms';
import type { QueryOutputOf } from '@zenith/shared/core';
import { db } from '../../db';
import {
  asyncTasks,
  cmsContents,
  cmsContentSuppressions,
  cmsContentWorkingCopies,
  cmsDeployments,
  cmsDeploymentStorage,
  cmsReleases,
  cmsReleaseActivations,
  cmsSiteGenerations,
  type CmsReleaseRow,
} from '../../db/schema';
import { assertCmsDeploymentStorageAvailable } from './cms-deployment-storage-state';
import type { DbTransaction } from '../../db/types';
import { requireRow } from '../../lib/db-assert';
import { entityMapper } from '../../lib/entity-map';
import { currentUserOrNull, hasPermission } from '../../lib/context';
import { listRows } from '../../lib/list-query';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import { enqueueAsyncTask, persistAsyncTask, persistSystemAsyncTask, registerTaskHandler } from '../../lib/task-center';
import { assertSiteAccess, ensureCmsSiteExists, invalidateSiteCache } from './cms-sites.service';
import { acquireCmsSitePublishLock } from './cms-site-publish-lock.service';
import { invalidateCmsSiteCaches } from './cms-cache.service';
import {
  applyCmsRevisionProjection,
  clearCmsRevisionSchedule,
  loadCmsPublishableRevision,
  loadCmsRevision,
  markCmsRevisionPublished,
  requireCmsWorkingCopy,
} from './cms-content-revisions.service';
import { buildCmsReleaseCandidate, newCmsDeploymentBuildPlan } from './cms-release-build.service';
import { dropCmsBuildStorage } from './cms-release-build-storage';
import {
  cmsGenerationSchemaName,
  hashCmsDeploymentManifest,
  verifyCmsGenerationArtifacts,
  withCmsGenerationTransaction,
} from './cms-generation-storage.service';
import { ensureSiteThemeCssAsset, renderSitePath } from './cms-render.service';
import { stripCmsPreviewScripts } from './cms-preview';
import { resolveEffectiveCmsSiteRow } from './cms-site-inheritance.service';
import { wakeCmsWebhookEvents, insertCmsContentWebhookOutbox } from './cms-webhook.service';
import { cmsDeliveryContentPaths, insertCmsDeliveryRun } from './cms-delivery-records';
import { bumpCmsVisibilityEpoch } from './cms-delivery-state';
import { insertCmsSubscriptionNotificationOutbox, enqueueCmsSubscriptionNotification } from './cms-stage4-tasks';
import { logContentOp } from './cms-content-op-logs.service';
import { requireCmsContentAccess } from './cms-content-access.service';
import { syncCmsResourceRefs } from './cms-resource-refs.service';
import { captureCmsConfiguration, type CmsCapturedConfiguration } from './cms-configuration-snapshot.service';
import { CMS_CONTENT_PUBLISH_COALESCE_MS, coalesceCmsContentReleaseInput } from './cms-content-publish-coalesce';
import { withCmsRevisionTaxonomyRows } from './cms-release-taxonomy';
import { cmsReleaseInputFingerprint } from './cms-release-fingerprint';
import { stageCmsConfigurationDraft } from './cms-configuration-drafts.service';
import { assertCmsReleaseSelectionAccess, cmsReleaseScope } from './cms-release-access.service';
import { isCmsRevisionAssetVisible } from './cms-asset-rights.service';
import { APP_TIME_ZONE, formatDateTime } from '../../lib/datetime';
import { formatCmsReleaseActivationTime, resolveCmsReleaseActivationTime } from './cms-release-time';
import type { TaskRunContext } from '../../lib/task-center/types';
import {
  collectScheduledJobs,
  listOverdueScheduledJobs,
  type ScheduledMonitorQuery,
} from '../../lib/job-monitor/scheduled';

export function cmsReleaseDueCondition(asOf: Date) {
  return and(eq(cmsReleases.status, 'scheduled'), isNotNull(cmsReleases.activateAt), lte(cmsReleases.activateAt, asOf));
}

const scheduledMonitor: ScheduledMonitorQuery = {
  key: 'cms-release',
  label: 'CMS 定时上线版本',
  table: cmsReleases,
  due: cmsReleaseDueCondition,
  id: cmsReleases.id,
  title: cmsReleases.name,
  status: cmsReleases.status,
  dueAt: cmsReleases.activateAt,
  dateColumn: cmsReleases.activateAt,
  drillDown: { path: '/cms/publishing', label: '查看发布中心' },
};

export function getCmsReleaseScheduledHealth() {
  return collectScheduledJobs(scheduledMonitor);
}
export function listOverdueCmsReleaseScheduled(limit: number) {
  return listOverdueScheduledJobs(scheduledMonitor, limit);
}

const mapRelease = entityMapper(cmsReleaseSchema, (row: CmsReleaseRow) => ({
  activateAt: formatCmsReleaseActivationTime(row.activateAt, row.timeZone),
}));
const mapDeployment = entityMapper(cmsDeploymentSchema);
const RELEASE_BUILD_TASK = 'cms-release-build';
async function lockCurrentReleaseExecution(
  tx: DbTransaction,
  execution: Pick<TaskRunContext, 'taskId' | 'dispatchToken'>,
) {
  const [run] = await tx
    .select({ cancelRequested: asyncTasks.cancelRequested })
    .from(asyncTasks)
    .where(
      and(
        eq(asyncTasks.id, execution.taskId),
        eq(asyncTasks.dispatchToken, execution.dispatchToken),
        eq(asyncTasks.status, 'running'),
      ),
    )
    .for('update')
    .limit(1);
  return run;
}
export async function requireRelease(id: number, options?: { skipAccessCheck?: boolean }): Promise<CmsReleaseRow> {
  const [row] = await db.select().from(cmsReleases).where(eq(cmsReleases.id, id)).limit(1);
  const release = requireRow(row, '发布单不存在');
  if (options?.skipAccessCheck) return release;
  const scope = await cmsReleaseScope(release.siteId);
  const [permitted] = await db
    .select({ id: cmsReleases.id })
    .from(cmsReleases)
    .where(and(eq(cmsReleases.id, id), scope))
    .limit(1);
  if (!permitted) throw new HTTPException(404, { message: '发布单不存在或无权访问其中对象' });
  return release;
}
async function activeGeneration(siteId: number, tx: DbTransaction | typeof db = db): Promise<number | null> {
  const [row] = await tx.select().from(cmsSiteGenerations).where(eq(cmsSiteGenerations.siteId, siteId)).limit(1);
  return row?.activeGenerationId ?? null;
}

export async function listCmsReleases(query: QueryOutputOf<typeof cmsReleaseContract.list>) {
  const scope = await cmsReleaseScope(query.siteId);
  return listRows({
    page: query.page,
    pageSize: query.pageSize,
    table: cmsReleases,
    where: buildWhere(
      eq(cmsReleases.siteId, query.siteId),
      scope,
      query.status ? eq(cmsReleases.status, query.status) : undefined,
      keywordCondition(query.keyword, [cmsReleases.name], 'ilike'),
      ...dateRangeConditions(cmsReleases.createdAt, query.startTime, query.endTime),
    ),
    orderBy: [desc(cmsReleases.id)],
    map: mapRelease,
  });
}
export async function getCmsReleaseDetail(id: number) {
  const release = await requireRelease(id);
  const [deployment] = release.deploymentId
    ? await db.select().from(cmsDeployments).where(eq(cmsDeployments.id, release.deploymentId)).limit(1)
    : [];
  const activeGenerationId = await activeGeneration(release.siteId);
  const [storage] = deployment
    ? await db
        .select({ state: cmsDeploymentStorage.storageState })
        .from(cmsDeploymentStorage)
        .where(eq(cmsDeploymentStorage.deploymentId, deployment.id))
        .limit(1)
    : [];
  const blockingChecks: string[] = [];
  if (release.status !== 'active' && activeGenerationId !== release.baseGenerationId)
    blockingChecks.push('当前公开代次已变化，请创建基于最新代次的发布单');
  if (!deployment || !['ready', 'active', 'retired'].includes(deployment.status))
    blockingChecks.push('候选部署尚未成功构建');
  if (release.error) blockingChecks.push(release.error);
  if (storage && storage.state !== 'available')
    blockingChecks.push(
      storage.state === 'purged' ? '部署存储已回收，不能预览或回滚' : '部署存储正在回收，不能预览或回滚',
    );
  const activations = await db
    .select()
    .from(cmsReleaseActivations)
    .where(eq(cmsReleaseActivations.releaseId, id))
    .orderBy(desc(cmsReleaseActivations.id))
    .limit(100);
  return {
    ...mapRelease(release),
    deployment: deployment ? mapDeployment({ ...deployment, storageState: storage?.state ?? 'available' }) : null,
    activeGenerationId,
    blockingChecks,
    activations: activations.map(entityMapper(cmsReleaseActivationSchema)),
  };
}
export async function previewCmsRelease(id: number, path: string) {
  const release = await requireRelease(id);
  if (!release.deploymentId || !['ready', 'scheduled', 'active', 'superseded'].includes(release.status))
    throw new HTTPException(409, { message: '请先成功构建候选部署再预览' });
  await assertCmsDeploymentStorageAvailable(db, release.deploymentId);
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.split('/').some((segment) => segment === '..' || segment === '.')
  )
    throw new HTTPException(400, { message: '预览仅支持当前站点路径' });
  return withCmsGenerationTransaction(release.siteId, release.deploymentId, true, async () => {
    const site = await resolveEffectiveCmsSiteRow(release.siteId);
    const rendered = await renderSitePath(site, '', path.replace(/^\/+/, ''));
    if (rendered.status === 302) throw new HTTPException(400, { message: '外链目标请直接打开，不能作为部署页面预览' });
    const theme = await ensureSiteThemeCssAsset(site);
    const html = stripCmsPreviewScripts(rendered.html).replace(
      /<link\b[^>]*href=["'][^"']*_assets\/theme\.[^"']+\.css["'][^>]*>/gi,
      `<style>${theme.css.replace(/<\/style/gi, '<\\/style')}</style>`,
    );
    return { html, status: rendered.status, path, generationId: release.deploymentId! };
  });
}

export async function createCmsRelease(
  input: CreateCmsReleaseInput,
  captured?: CmsCapturedConfiguration,
  source: CmsRelease['source'] = 'manual',
  expectedGenerationId?: number | null,
  expectedSource?: { id: number; fingerprint: string },
  options?: { skipAccessCheck?: boolean; mergePendingContent?: boolean },
): Promise<CmsRelease> {
  const activateAt = resolveCmsReleaseActivationTime(input.activateAt, input.timeZone);
  if (
    !captured &&
    !input.revisionIds.length &&
    !input.withdrawContentIds.length &&
    !input.pageIds.length &&
    !input.widgetIds.length &&
    !input.includeSiteConfiguration
  )
    throw new HTTPException(400, { message: '请至少选择一个内容修订、页面、部件或站点配置' });
  const configurationRequested = captured
    ? captured.items.length > 0
    : Boolean(input.includeSiteConfiguration || input.pageIds.length || input.widgetIds.length);
  // 系统上下文（定时扫描/工作流回调）无登录主体：权限已在创建/审批环节校验，此处不再重复要求登录态
  if (
    !options?.skipAccessCheck &&
    (input.autoActivate || input.activateAt) &&
    !(await hasPermission('cms:publish:manage')) &&
    (configurationRequested || !(await hasPermission('cms:content:publish')))
  )
    throw new HTTPException(403, { message: '缺少所选发布单的自动激活权限' });
  if (!options?.skipAccessCheck) {
    await assertSiteAccess(input.siteId);
    await assertCmsReleaseSelectionAccess(
      input.siteId,
      input.revisionIds,
      input.withdrawContentIds,
      captured
        ? captured.items.length > 0 || (!input.revisionIds.length && !input.withdrawContentIds.length)
        : Boolean(input.includeSiteConfiguration || input.pageIds.length || input.widgetIds.length),
    );
  }
  await ensureCmsSiteExists(input.siteId);
  const ids = [...new Set(input.revisionIds)];
  let effectiveIds = ids;
  const withdrawals = [...new Set(input.withdrawContentIds)];
  const release = await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, input.siteId);
    if (expectedGenerationId !== undefined && (await activeGeneration(input.siteId, tx)) !== expectedGenerationId)
      throw new HTTPException(409, { message: '公开版本再次变化，请刷新差异后重新准备发布单' });
    if (expectedSource) {
      const [original] = await tx
        .select()
        .from(cmsReleases)
        .where(eq(cmsReleases.id, expectedSource.id))
        .for('share')
        .limit(1);
      if (
        !original ||
        original.siteId !== input.siteId ||
        cmsReleaseInputFingerprint(original) !== expectedSource.fingerprint
      )
        throw new HTTPException(409, { message: '发布草稿已有变化，请重新审阅后再准备' });
    }
    const baseGenerationId = captured ? captured.baseGenerationId : await activeGeneration(input.siteId, tx);
    if (
      options?.mergePendingContent &&
      source === 'content' &&
      input.autoActivate &&
      !activateAt &&
      !captured &&
      !withdrawals.length
    ) {
      effectiveIds =
        (await coalesceCmsContentReleaseInput(tx, { siteId: input.siteId, baseGenerationId, revisionIds: ids })) ?? ids;
    }
    const configuration =
      captured ??
      (await captureCmsConfiguration(
        tx,
        input.siteId,
        expectedSource ? { ...input, allowDeletedSelection: true } : input,
      ));
    const items: CmsRelease['items'] = [];
    const referencedTagIds = new Set<number>();
    for (const id of effectiveIds) {
      const revision = await loadCmsPublishableRevision(tx, id);
      for (const tagId of revision.snapshot.tagIds ?? []) referencedTagIds.add(tagId);
      if (!(await isCmsRevisionAssetVisible(revision.snapshot, tx)))
        throw new HTTPException(409, { message: '发布修订包含已撤权或授权过期的素材' });
      if (revision.siteId !== input.siteId) throw new HTTPException(400, { message: '发布单修订必须属于同一站点' });
      if (items.some((item) => item.contentId === revision.contentId))
        throw new HTTPException(400, { message: '同一内容不能同时发布两个修订' });
      if (withdrawals.includes(revision.contentId))
        throw new HTTPException(400, { message: '同一内容不能同时发布与撤下' });
      items.push({
        contentId: revision.contentId,
        revisionId: revision.id,
        title: revision.payload.title,
        action: 'publish',
      });
    }
    if (withdrawals.length) {
      const rows = await tx
        .select()
        .from(cmsContents)
        .where(and(eq(cmsContents.siteId, input.siteId), inArray(cmsContents.id, withdrawals)));
      if (rows.length !== withdrawals.length) throw new HTTPException(404, { message: '撤下内容不存在或不属于本站' });
      items.push(
        ...rows.map((row) => ({ contentId: row.id, revisionId: null, title: row.title, action: 'withdraw' as const })),
      );
    }
    if (referencedTagIds.size)
      configuration.snapshot = await withCmsRevisionTaxonomyRows(
        tx,
        input.siteId,
        baseGenerationId,
        [...referencedTagIds],
        configuration.snapshot,
      );
    configuration.snapshot.publicContentGuards = items.length
      ? await tx
          .select({ id: cmsContents.id, version: cmsContents.version, status: cmsContents.status })
          .from(cmsContents)
          .where(
            inArray(
              cmsContents.id,
              items.map((item) => item.contentId),
            ),
          )
      : [];
    const [row] = await tx
      .insert(cmsReleases)
      .values({
        siteId: input.siteId,
        name: input.name,
        source,
        items,
        configurationItems: configuration.items,
        configurationSnapshot: configuration.snapshot,
        baseGenerationId,
        activateAt,
        timeZone: input.timeZone,
        autoActivate: input.autoActivate || Boolean(input.activateAt),
      })
      .returning();
    await syncCmsResourceRefs(tx, 'release', row.id, input.siteId, row);
    return row;
  });
  return mapRelease(release);
}

export async function buildCmsRelease(
  id: number,
  options?: { skipAccessCheck?: boolean; nextRunAt?: Date | null },
): Promise<CmsRelease> {
  const initial = await requireRelease(id, options);
  const result = await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, initial.siteId);
    let [locked] = await tx.select().from(cmsReleases).where(eq(cmsReleases.id, id)).for('update').limit(1);
    if (!locked || !['draft', 'failed'].includes(locked.status))
      throw new HTTPException(409, { message: '仅草稿或构建失败的发布单可以构建' });
    const currentGenerationId = await activeGeneration(locked.siteId, tx);
    if (currentGenerationId !== locked.baseGenerationId) {
      // Content-only releases carry approved revisions and no working site
      // configuration. Rebuild them on the latest public set before freezing.
      const canAdvance =
        (locked.source === 'content' && !locked.configurationItems.length) ||
        (locked.source === 'configuration' && locked.status === 'draft' && locked.deploymentId === null);
      if (!canAdvance) throw new HTTPException(409, { message: '发布基代已变化，请新建发布单' });
      [locked] = await tx
        .update(cmsReleases)
        .set({ baseGenerationId: currentGenerationId })
        .where(eq(cmsReleases.id, id))
        .returning();
    }
    if (locked.baseGenerationId) await assertCmsDeploymentStorageAvailable(tx, locked.baseGenerationId);
    const readiness = await inspectCmsReleaseReadiness(tx, locked);
    const blocking = cmsReleaseBlockingMessage(readiness.checks);
    if (blocking) throw new HTTPException(409, { message: blocking });
    const [baseDeployment] = locked.baseGenerationId
      ? await tx
          .select({
            id: cmsDeployments.id,
            contentOnly: cmsDeployments.contentOnly,
            configGenerationId: cmsDeployments.configGenerationId,
          })
          .from(cmsDeployments)
          .where(eq(cmsDeployments.id, locked.baseGenerationId))
          .limit(1)
      : [];
    const contentOnly =
      locked.source === 'content' && locked.configurationItems.length === 0 && Boolean(baseDeployment);
    const configGenerationId = baseDeployment
      ? baseDeployment.contentOnly
        ? baseDeployment.configGenerationId
        : baseDeployment.id
      : null;
    const [deployment] = await tx
      .insert(cmsDeployments)
      .values({
        siteId: locked.siteId,
        releaseId: id,
        contentOnly,
        configGenerationId,
        buildPlan: newCmsDeploymentBuildPlan(),
      })
      .returning();
    const [updated] = await tx
      .update(cmsReleases)
      .set({ status: 'building', deploymentId: deployment.id, error: null })
      .where(eq(cmsReleases.id, id))
      .returning();
    const taskInput = {
      taskType: RELEASE_BUILD_TASK,
      title: `CMS 发布单：${locked.name}`,
      tenantId: null,
      payload: { siteId: locked.siteId, releaseId: id, deploymentId: deployment.id },
      idempotencyKey: `cms-release:${id}:deployment:${deployment.id}`,
      nextRunAt: options?.nextRunAt ?? null,
    };
    const task = options?.skipAccessCheck
      ? await persistSystemAsyncTask(tx, { ...taskInput, payload: { ...taskInput.payload, system: true } }, null)
      : await persistAsyncTask(tx, taskInput);
    await tx
      .update(cmsDeployments)
      .set({ taskIds: [task.id] })
      .where(eq(cmsDeployments.id, deployment.id));
    return { release: updated, task };
  });
  await enqueueAsyncTask(result.task.id).catch(() => undefined); // Durable pending recovery retries queue delivery.
  return mapRelease(result.release);
}

export { withCmsRevisionTaxonomyRows } from './cms-release-taxonomy';

/** The editor submits a revision. Public rows are untouched until the candidate succeeds. */
export async function createCmsContentRelease(input: {
  contentId: number;
  revisionId: number;
  expectedVersion?: number;
  skipAccessCheck?: boolean;
}): Promise<CmsRelease> {
  if (!input.skipAccessCheck) await requireCmsContentAccess(input.contentId);
  const revision = await loadCmsPublishableRevision(db, input.revisionId);
  if (revision.contentId !== input.contentId) throw new HTTPException(400, { message: '修订不属于指定内容' });
  const working = await requireCmsWorkingCopy(db, input.contentId);
  if (input.expectedVersion != null && working.version !== input.expectedVersion)
    throw new HTTPException(409, { message: '工作稿版本已变化，请刷新后重试' });
  const [pending] = await db
    .select()
    .from(cmsReleases)
    .where(
      and(
        eq(cmsReleases.siteId, revision.siteId),
        eq(cmsReleases.source, 'content'),
        eq(cmsReleases.autoActivate, true),
        input.skipAccessCheck
          ? sql`jsonb_array_length(${cmsReleases.items})=1`
          : await cmsReleaseScope(revision.siteId),
        inArray(cmsReleases.status, ['draft', 'building', 'ready', 'scheduled']),
        sql`${cmsReleases.items} @> ${JSON.stringify([{ contentId: input.contentId, revisionId: input.revisionId }])}::jsonb`,
      ),
    )
    .orderBy(desc(cmsReleases.id))
    .limit(1);
  if (pending) {
    if (pending.status !== 'draft') return mapRelease(pending);
    return buildCmsRelease(pending.id, { skipAccessCheck: input.skipAccessCheck });
  }
  const created = await createCmsRelease(
    {
      siteId: revision.siteId,
      name: `发布：${revision.payload.title}`,
      revisionIds: [revision.id],
      withdrawContentIds: [],
      autoActivate: true,
      pageIds: [],
      widgetIds: [],
      includeSiteConfiguration: false,
      activateAt: revision.payload.scheduledAt ? formatDateTime(revision.payload.scheduledAt) : null,
      timeZone: APP_TIME_ZONE,
    },
    undefined,
    'content',
    undefined,
    undefined,
    { skipAccessCheck: input.skipAccessCheck, mergePendingContent: true },
  );
  if (created.status !== 'draft') return created;
  return buildCmsRelease(created.id, {
    skipAccessCheck: input.skipAccessCheck,
    nextRunAt: new Date(Date.now() + CMS_CONTENT_PUBLISH_COALESCE_MS),
  });
}

export async function createCmsConfigurationRelease(
  siteId: number,
  sourceTaskId: number,
  reason: string | undefined,
  captured: CmsCapturedConfiguration,
): Promise<CmsRelease> {
  await assertSiteAccess(siteId);
  // Source IDs and reasons remain on the originating task. Saving a configuration
  // draft never creates a candidate build or claims that anything is online.
  void sourceTaskId;
  void reason;
  const release = await db.transaction((tx) => stageCmsConfigurationDraft(tx, siteId, captured));
  return mapRelease(release);
}

/** Restore the fixed public projection; live counters and identity/audit ownership are preserved. */
async function restoreProjection(
  tx: DbTransaction,
  siteId: number,
  generationId: number,
  previousGenerationId: number | null,
  explicitlyPublishedIds: number[],
): Promise<void> {
  const schema = cmsGenerationSchemaName(generationId);
  const columns = await tx.execute<{ name: string }>(
    sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema='public' AND table_name='cms_contents' AND is_generated='NEVER' ORDER BY ordinal_position`,
  );
  const kept = new Set([
    'id',
    'site_id',
    'created_at',
    'created_by',
    'updated_by',
    'updated_at',
    'dept_id',
    'view_count',
    'like_count',
    'favorite_count',
    'version',
    'member_id',
    'locked_at',
    'locked_by',
    'lock_reason',
    'deleted_at',
    'archived_at',
    'mapping_source_id',
    'distribution_rule_id',
    'distribution_source_id',
    'distribution_source_version',
  ]);
  const names = columns.map((row) => row.name).filter((name) => !kept.has(name));
  if (names.some((name) => !/^[a-z][a-z0-9_]*$/.test(name))) throw new Error('Invalid content column');
  const runtimeKeys = [...kept].map((name) => `'${name}'`).join(',');
  const conflictingLocks = await tx.execute<{ id: number }>(
    sql.raw(
      `SELECT target.id FROM public.cms_contents target JOIN "${schema}".cms_content_projection snapshot ON snapshot.id=target.id WHERE target.site_id=${siteId} AND target.locked_at IS NOT NULL AND (to_jsonb(target)-ARRAY[${runtimeKeys}]::text[]) IS DISTINCT FROM (to_jsonb(snapshot)-ARRAY[${runtimeKeys}]::text[]) LIMIT 1`,
    ),
  );
  if (conflictingLocks.length)
    throw new HTTPException(409, { message: `内容 #${conflictingLocks[0].id} 已合规锁定，本次部署不能改变其公开内容` });
  const notExplicitlyPublished = explicitlyPublishedIds.length
    ? `target.id NOT IN (${explicitlyPublishedIds.join(',')})`
    : 'true';
  const priorOffline = previousGenerationId
    ? `EXISTS (SELECT 1 FROM "${cmsGenerationSchemaName(previousGenerationId)}".cms_content_projection prior WHERE prior.id=target.id AND prior.status='offline')`
    : 'false';
  const assignments = names
    .map((name) =>
      name === 'status'
        ? // 手动离线守卫（保护运营显式下线不被后续发布单轮换意外恢复）：仅当上代快照同样为 published（即离线不是上代带下来的）且内容版本未被投影推进过时才保留 offline；
          // 上代已 offline 的内容（被上一代带下线）回滚恢复 snapshot.status，避免视图 identity=published 守卫与离线状态死锁
          `status=CASE WHEN target.status='offline' AND snapshot.status='published' AND ${notExplicitlyPublished} AND NOT (${priorOffline}) AND target.version=snapshot.version THEN target.status ELSE snapshot.status END`
        : `"${name}" = snapshot."${name}"`,
    )
    .join(',');
  await tx.execute(
    sql.raw(
      `UPDATE public.cms_contents target SET ${assignments},updated_at=now() FROM "${schema}".cms_content_projection snapshot WHERE target.id=snapshot.id AND target.site_id=${siteId} AND target.locked_at IS NULL AND target.deleted_at IS NULL AND target.archived_at IS NULL`,
    ),
  );
  await tx.execute(
    sql`UPDATE public.cms_contents SET status='offline' WHERE site_id=${siteId} AND status='published' AND id NOT IN (${sql.raw(`SELECT id FROM "${schema}".cms_content_projection`)})`,
  );
  for (const table of ['cms_content_tags', 'cms_content_channels', 'cms_content_relations']) {
    await tx.execute(
      sql.raw(
        `DELETE FROM public.${table} WHERE content_id IN (SELECT id FROM public.cms_contents WHERE site_id=${siteId} AND locked_at IS NULL AND deleted_at IS NULL AND archived_at IS NULL)`,
      ),
    );
    await tx.execute(
      sql.raw(
        `INSERT INTO public.${table} SELECT relation.* FROM "${schema}".${table} relation JOIN public.cms_contents owner ON owner.id=relation.content_id WHERE owner.locked_at IS NULL AND owner.deleted_at IS NULL AND owner.archived_at IS NULL`,
      ),
    );
  }
}

export async function activateCmsRelease(
  id: number,
  expectedGenerationId: number | null,
  rollback = false,
  execution?: Pick<TaskRunContext, 'taskId' | 'dispatchToken'>,
  options?: { skipAccessCheck?: boolean },
): Promise<CmsRelease> {
  const release = await requireRelease(id, options);
  if (
    !options?.skipAccessCheck &&
    !(await hasPermission('cms:publish:manage')) &&
    (rollback || release.configurationItems.length > 0 || !(await hasPermission('cms:content:publish')))
  )
    throw new HTTPException(403, { message: '发布单激活权限已失效' });
  const [preparedDeployment] = release.deploymentId
    ? await db.select().from(cmsDeployments).where(eq(cmsDeployments.id, release.deploymentId)).limit(1)
    : [];
  if (!preparedDeployment?.snapshot) throw new HTTPException(409, { message: '候选部署尚未完成' });
  await assertCmsDeploymentStorageAvailable(db, preparedDeployment.id);
  if (preparedDeployment.contentOnly && preparedDeployment.configGenerationId)
    await assertCmsDeploymentStorageAvailable(db, preparedDeployment.configGenerationId);
  if (rollback && !options?.skipAccessCheck) {
    const currentId = await activeGeneration(release.siteId);
    const [currentDeployment] = currentId
      ? await db.select().from(cmsDeployments).where(eq(cmsDeployments.id, currentId)).limit(1)
      : [];
    await assertCmsReleaseSelectionAccess(
      release.siteId,
      [
        ...new Set(
          [...preparedDeployment.snapshot.revisions, ...(currentDeployment?.snapshot?.revisions ?? [])].map(
            (entry) => entry.revisionId,
          ),
        ),
      ],
      [],
      true,
    );
  }
  if (hashCmsDeploymentManifest(preparedDeployment.snapshot) !== preparedDeployment.manifestHash)
    throw new HTTPException(409, { message: '部署清单完整性校验失败' });
  await verifyCmsGenerationArtifacts(preparedDeployment.id, preparedDeployment.snapshot);
  const result = await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, release.siteId);
    await assertCmsDeploymentStorageAvailable(tx, preparedDeployment.id);
    if (preparedDeployment.contentOnly && preparedDeployment.configGenerationId)
      await assertCmsDeploymentStorageAvailable(tx, preparedDeployment.configGenerationId);
    if (execution) {
      const run = await lockCurrentReleaseExecution(tx, execution);
      if (!run || run.cancelRequested) throw new HTTPException(409, { message: '发布执行轮次已失效或已取消' });
    }
    const [locked] = await tx.select().from(cmsReleases).where(eq(cmsReleases.id, id)).for('update').limit(1);
    if (!locked?.deploymentId) throw new HTTPException(409, { message: '发布单尚未生成候选部署' });
    const current = await activeGeneration(locked.siteId, tx);
    if (current === locked.deploymentId && locked.status === 'active')
      return {
        release: locked,
        webhooks: [],
        notifications: [],
        effects: [],
        cdnTaskId: null,
        previousGenerationId: null,
      };
    if (current !== expectedGenerationId || (!rollback && current !== locked.baseGenerationId))
      throw new HTTPException(409, { message: '公开代次已变化，本次激活没有覆盖其他发布' });
    const allowed = rollback ? ['active', 'superseded'] : ['ready', 'scheduled'];
    if (!allowed.includes(locked.status)) throw new HTTPException(409, { message: '发布单状态不允许激活' });
    const [deployment] = await tx
      .select()
      .from(cmsDeployments)
      .where(eq(cmsDeployments.id, locked.deploymentId))
      .for('update')
      .limit(1);
    if (!deployment?.snapshot || !['ready', 'retired', 'active'].includes(deployment.status))
      throw new HTTPException(409, { message: '候选部署未完成或已损坏' });
    const now = new Date();
    if (!(await isCmsRevisionAssetVisible(locked.configurationSnapshot, tx)))
      throw new HTTPException(409, { message: '候选配置素材已撤权或过期，拒绝激活' });
    const rollbackAffected =
      rollback && current
        ? await tx.execute<{ id: number }>(
            sql.raw(`
      SELECT coalesce(next.id,previous.id) AS id FROM "${cmsGenerationSchemaName(deployment.id)}".cms_content_projection next
      FULL JOIN "${cmsGenerationSchemaName(current)}".cms_content_projection previous ON previous.id=next.id
      WHERE (next.status='published' OR previous.status='published') AND
      (next.status IS DISTINCT FROM previous.status OR next.body IS DISTINCT FROM previous.body OR next.title IS DISTINCT FROM previous.title
       OR next.extend IS DISTINCT FROM previous.extend OR next.channel_id IS DISTINCT FROM previous.channel_id
       OR next.slug IS DISTINCT FROM previous.slug OR next.media_data IS DISTINCT FROM previous.media_data
       OR next.attachments IS DISTINCT FROM previous.attachments OR next.cover_image IS DISTINCT FROM previous.cover_image)
    `),
          )
        : [];
    const currentDeployment = current
      ? (await tx.select().from(cmsDeployments).where(eq(cmsDeployments.id, current)).limit(1))[0]
      : null;
    const oldRevisions = new Map(
      currentDeployment?.snapshot?.revisions.map((entry) => [entry.contentId, entry.revisionId]) ?? [],
    );
    const nextRevisions = new Map(deployment.snapshot.revisions.map((entry) => [entry.contentId, entry.revisionId]));
    const affectedIds = rollback
      ? [
          ...new Set([
            ...rollbackAffected.map((row) => row.id),
            ...[...new Set([...oldRevisions.keys(), ...nextRevisions.keys()])].filter(
              (contentId) => oldRevisions.get(contentId) !== nextRevisions.get(contentId),
            ),
          ]),
        ]
      : locked.items.map((item) => item.contentId);
    const oldDeliveryPaths = await cmsDeliveryContentPaths(
      tx,
      locked.siteId,
      affectedIds.filter((contentId) => !nextRevisions.has(contentId)),
      'withdrawn',
    );
    if (rollback)
      await tx
        .select({ id: cmsContentWorkingCopies.contentId })
        .from(cmsContentWorkingCopies)
        .where(
          sql`${cmsContentWorkingCopies.contentId} IN (SELECT ${cmsContents.id} FROM ${cmsContents} WHERE ${cmsContents.siteId}=${locked.siteId})`,
        )
        .orderBy(asc(cmsContentWorkingCopies.contentId))
        .for('update');
    if (!rollback)
      for (const item of [...locked.items].sort((left, right) => left.contentId - right.contentId)) {
        await requireCmsWorkingCopy(tx, item.contentId, true);
        const [identity] = await tx
          .select()
          .from(cmsContents)
          .where(eq(cmsContents.id, item.contentId))
          .for('update')
          .limit(1);
        const guard = locked.configurationSnapshot.publicContentGuards?.find((entry) => entry.id === item.contentId);
        if (
          !identity ||
          !guard ||
          identity.version !== guard.version ||
          identity.status !== guard.status ||
          identity.lockedAt ||
          identity.deletedAt ||
          identity.archivedAt
        )
          throw new HTTPException(409, { message: '发布单创建后内容公开状态或合规状态已变化，请重新创建发布单' });
      }
    if (!rollback)
      for (const item of locked.items) {
        if (!item.revisionId) continue;
        const revision = await loadCmsPublishableRevision(tx, item.revisionId);
        if (!(await isCmsRevisionAssetVisible(revision.snapshot, tx)))
          throw new HTTPException(409, { message: '修订素材授权已变化，拒绝激活' });
        if (
          !deployment.snapshot.revisions.some(
            (entry) => entry.revisionId === revision.id && entry.hash === revision.hash,
          )
        )
          throw new HTTPException(409, { message: '发布修订与构建快照不一致' });
        const [candidate] = await tx
          .select({ publishedAt: sql<Date | null>`cms_contents.published_at`.mapWith(cmsContents.publishedAt) })
          .from(sql.raw(`"${cmsGenerationSchemaName(deployment.id)}".cms_content_projection AS cms_contents`))
          .where(eq(cmsContents.id, revision.contentId))
          .limit(1);
        await applyCmsRevisionProjection(tx, revision, {
          publishedAt: candidate?.publishedAt ?? now,
          generationId: deployment.id,
        });
        await markCmsRevisionPublished(tx, revision.contentId, revision.id);
        await clearCmsRevisionSchedule(tx, revision);
      }
    if (rollback) await restoreProjection(tx, locked.siteId, deployment.id, current, []);
    else
      for (const item of locked.items.filter((entry) => entry.action === 'withdraw')) {
        await tx
          .update(cmsContents)
          .set({ status: 'offline', scheduledAt: null, version: sql`${cmsContents.version}+1` })
          .where(eq(cmsContents.id, item.contentId));
      }
    if (rollback)
      for (const contentId of affectedIds) {
        await tx
          .update(cmsContents)
          .set({ version: sql`${cmsContents.version}+1` })
          .where(eq(cmsContents.id, contentId));
        const revisionId = nextRevisions.get(contentId);
        await markCmsRevisionPublished(tx, contentId, revisionId ?? null);
      }
    if (current) {
      await tx.update(cmsDeployments).set({ status: 'retired' }).where(eq(cmsDeployments.id, current));
      await tx
        .update(cmsReleases)
        .set({ status: 'superseded' })
        .where(and(eq(cmsReleases.siteId, locked.siteId), eq(cmsReleases.status, 'active')));
    }
    await tx
      .insert(cmsSiteGenerations)
      .values({ siteId: locked.siteId, activeGenerationId: deployment.id, revision: 1 })
      .onConflictDoUpdate({
        target: cmsSiteGenerations.siteId,
        set: { activeGenerationId: deployment.id, revision: sql`${cmsSiteGenerations.revision}+1`, updatedAt: now },
      });
    await tx
      .update(cmsDeployments)
      .set({ status: 'active', activatedAt: now, error: null })
      .where(eq(cmsDeployments.id, deployment.id));
    const [updated] = await tx
      .update(cmsReleases)
      .set({ status: 'active', error: null })
      .where(eq(cmsReleases.id, id))
      .returning();
    await syncCmsCollectionState(tx, locked.siteId, rollback ? 'rollback' : 'activation');
    const actor = currentUserOrNull();
    const [activation] = await tx
      .insert(cmsReleaseActivations)
      .values({
        siteId: locked.siteId,
        releaseId: locked.id,
        fromGenerationId: current,
        toGenerationId: deployment.id,
        action: rollback ? 'rollback' : 'activate',
        operatorId: actor?.userId ?? null,
        operatorName: actor?.username ?? '系统',
      })
      .returning();
    await recordCmsEditorialActivation(tx, {
      siteId: locked.siteId,
      releaseId: locked.id,
      deploymentId: deployment.id,
      activationId: activation.id,
      activatedAt: now,
      revisions: deployment.snapshot.revisions,
    });
    const webhooks = [];
    const notifications = [];
    const effects = [];
    for (const contentId of affectedIds) {
      const [content] = await tx.select().from(cmsContents).where(eq(cmsContents.id, contentId)).limit(1);
      if (content) {
        webhooks.push(
          await insertCmsContentWebhookOutbox(
            tx,
            content.status === 'published' ? 'cms.content.published' : 'cms.content.offline',
            content,
          ),
        );
        await logContentOp(
          tx,
          content.id,
          content.status === 'published' ? 'published' : 'offlined',
          `${rollback ? '回滚' : '激活'}发布单 #${locked.id}，激活记录 #${activation.id}`,
        );
        if (content.status === 'published')
          notifications.push(await insertCmsSubscriptionNotificationOutbox(tx, content));
        const effect = {
          taskType: 'cms-publication-effects',
          title: `内容交付：${content.title}`,
          tenantId: null,
          payload: {
            contentId: content.id,
            contentVersion: content.version,
            activationId: activation.id,
            siteId: locked.siteId,
          },
          idempotencyKey: `cms-publication-effects:${activation.id}:${content.id}`,
        };
        effects.push(actor ? await persistAsyncTask(tx, effect) : await persistSystemAsyncTask(tx, effect, null));
      }
    }
    const visibleIds = affectedIds.filter((contentId) => nextRevisions.has(contentId));
    const withdrawnIds = affectedIds.filter((contentId) => !nextRevisions.has(contentId));
    const delivery = await insertCmsDeliveryRun(tx, locked.siteId, {
      eventKey: `activation:${activation.id}`,
      cause: rollback ? 'rollback' : 'activate',
      paths: [
        ...oldDeliveryPaths,
        ...(await cmsDeliveryContentPaths(tx, locked.siteId, withdrawnIds, 'withdrawn')),
        ...(await cmsDeliveryContentPaths(tx, locked.siteId, visibleIds, 'visible')),
      ],
    });
    const deliveryIds = [...notifications, ...effects]
      .flatMap((task) => (task ? [task.id] : []))
      .concat(delivery.taskId);
    await tx
      .update(cmsDeployments)
      .set({ taskIds: [...new Set([...(deployment.taskIds ?? []), ...deliveryIds])] })
      .where(eq(cmsDeployments.id, deployment.id));
    return {
      release: updated,
      webhooks,
      notifications,
      effects,
      cdnTaskId: delivery.taskId,
      previousGenerationId: current,
    };
  });
  invalidateSiteCache();
  await invalidateCmsSiteCaches(release.siteId);
  await wakeCmsWebhookEvents();
  await Promise.all(result.notifications.map(enqueueCmsSubscriptionNotification));
  await Promise.all(result.effects.map((task) => enqueueAsyncTask(task.id).catch(() => undefined)));
  if (result.cdnTaskId) await enqueueAsyncTask(result.cdnTaskId).catch(() => undefined);
  for (const generationId of new Set([result.release.deploymentId, result.previousGenerationId]))
    if (generationId) await dropCmsBuildStorage(generationId);
  // Activation can push a site over its generation cap; trigger retention immediately in addition to the hourly scan.
  try {
    const { dispatchCmsDeploymentRetention } = await import('./cms-deployment-retention-tasks');
    await dispatchCmsDeploymentRetention(release.siteId);
  } catch {
    /* Best-effort trigger; hourly retention dispatch remains the backstop. */
  }
  return mapRelease(result.release);
}

export async function cancelCmsRelease(id: number): Promise<CmsRelease> {
  const release = await requireRelease(id);
  return db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, release.siteId);
    const [row] = await tx
      .update(cmsReleases)
      .set({ status: 'cancelled' })
      .where(
        and(eq(cmsReleases.id, id), inArray(cmsReleases.status, ['draft', 'building', 'ready', 'scheduled', 'failed'])),
      )
      .returning();
    if (!row) throw new HTTPException(409, { message: '已生效的发布单不能取消，请使用回滚或撤下' });
    if (row.source === 'content') {
      for (const item of row.items)
        if (item.revisionId) await clearCmsRevisionSchedule(tx, await loadCmsRevision(tx, item.revisionId));
    }
    return mapRelease(row);
  });
}

export async function suppressCmsContent(contentId: number, reason: string, suppressed: boolean): Promise<void> {
  const row = await requireCmsContentAccess(contentId);
  const task = await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, row.siteId);
    if (suppressed)
      await tx
        .insert(cmsContentSuppressions)
        .values({ contentId, siteId: row.siteId, reason })
        .onConflictDoUpdate({ target: cmsContentSuppressions.contentId, set: { reason, updatedAt: new Date() } });
    else await tx.delete(cmsContentSuppressions).where(eq(cmsContentSuppressions.contentId, contentId));
    // A visibility-only change still advances incremental delivery cursors.
    await tx
      .update(cmsContents)
      .set({ version: sql`${cmsContents.version}` })
      .where(eq(cmsContents.id, contentId));
    const epoch = await bumpCmsVisibilityEpoch(tx, row.siteId);
    return insertCmsDeliveryRun(tx, row.siteId, {
      eventKey: `visibility:${contentId}:${epoch}`,
      cause: suppressed ? 'withdraw' : 'restore',
      paths: await cmsDeliveryContentPaths(tx, row.siteId, [contentId], suppressed ? 'withdrawn' : 'visible'),
    });
  });
  await invalidateCmsSiteCaches(row.siteId);
  await enqueueAsyncTask(task.taskId).catch(() => undefined);
}

export async function activateScheduledCmsReleases(): Promise<number> {
  // A process can die before a handler's catch executes. Reconcile only after
  // task-center recovery has made the durable task terminal.
  const abandoned = await db
    .select()
    .from(cmsReleases)
    .where(
      and(
        eq(cmsReleases.status, 'building'),
        sql`NOT EXISTS (
    SELECT 1 FROM ${asyncTasks} WHERE ${asyncTasks.taskType}=${RELEASE_BUILD_TASK}
    AND ${asyncTasks.payload}->>'releaseId'=${cmsReleases.id}::text
    AND ${asyncTasks.status} IN ('pending','running')
  )`,
      ),
    )
    .limit(100);
  for (const row of abandoned) {
    await db
      .update(cmsReleases)
      .set({ status: 'failed', error: '构建任务已结束但尚未完成发布准备，可重新构建' })
      .where(and(eq(cmsReleases.id, row.id), eq(cmsReleases.status, 'building')));
  }
  const due = await db
    .select()
    .from(cmsReleases)
    .where(cmsReleaseDueCondition(new Date()))
    .orderBy(asc(cmsReleases.activateAt))
    .limit(100);
  let activated = 0;
  for (const row of due) {
    try {
      const current = await activeGeneration(row.siteId);
      if (row.source === 'content' && !row.configurationItems.length && current !== row.baseGenerationId) {
        const [reset] = await db
          .update(cmsReleases)
          .set({ status: 'draft', deploymentId: null })
          .where(and(eq(cmsReleases.id, row.id), eq(cmsReleases.status, 'scheduled')))
          .returning();
        if (reset) await buildCmsRelease(row.id, { skipAccessCheck: true });
        continue;
      }
      await activateCmsRelease(row.id, row.baseGenerationId, false, undefined, { skipAccessCheck: true });
      activated++;
    } catch (error) {
      await db
        .update(cmsReleases)
        .set({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
        .where(and(eq(cmsReleases.id, row.id), inArray(cmsReleases.status, ['scheduled', 'draft'])));
    }
  }
  return activated;
}

export function registerCmsReleaseTaskHandler(): void {
  registerTaskHandler({
    taskType: RELEASE_BUILD_TASK,
    title: 'CMS 发布单构建',
    module: 'CMS内容管理',
    allowConcurrent: true,
    maxAttempts: 3,
    retryDelayMs: 5000,
    affinity: 'node',
    async run(ctx) {
      const releaseId = Number(ctx.payload.releaseId);
      const deploymentId = Number(ctx.payload.deploymentId);
      const [owner] = await db
        .select({ taskIds: cmsDeployments.taskIds })
        .from(cmsDeployments)
        .where(and(eq(cmsDeployments.id, deploymentId), eq(cmsDeployments.releaseId, releaseId)))
        .limit(1);
      if (!owner?.taskIds.includes(ctx.taskId)) return { skipped: true };
      // Only a task explicitly persisted for a system-approved release uses the scheduled execution path.
      const skipAccessCheck = ctx.payload.system === true && !currentUserOrNull();
      const release = await requireRelease(releaseId, { skipAccessCheck });
      if (
        release.deploymentId !== deploymentId ||
        !['building', 'failed', 'ready', 'scheduled'].includes(release.status)
      )
        return { skipped: true };
      try {
        const guard = async (tx: DbTransaction) => {
          const run = await lockCurrentReleaseExecution(tx, ctx);
          if (!run || run.cancelRequested) throw new Error('发布执行轮次已失效或已取消');
          const [current] = await tx
            .select({ status: cmsReleases.status, deploymentId: cmsReleases.deploymentId })
            .from(cmsReleases)
            .where(eq(cmsReleases.id, releaseId))
            .for('share')
            .limit(1);
          if (current?.status !== 'building' || current.deploymentId !== deploymentId)
            throw new Error('发布单已取消或已被其他候选部署接管');
        };
        await db.transaction(async (tx) => {
          const run = await lockCurrentReleaseExecution(tx, ctx);
          if (!run || run.cancelRequested) throw new Error('发布执行轮次已失效或已取消');
          await tx
            .update(cmsReleases)
            .set({ status: 'building', error: null })
            .where(
              and(
                eq(cmsReleases.id, releaseId),
                eq(cmsReleases.deploymentId, deploymentId),
                inArray(cmsReleases.status, ['building', 'failed', 'ready', 'scheduled']),
              ),
            );
        });
        const [deployment] = await db.select().from(cmsDeployments).where(eq(cmsDeployments.id, deploymentId)).limit(1);
        if (!deployment) throw new Error('候选部署不存在');
        await buildCmsReleaseCandidate(release, deployment, ctx, guard);
        const status = release.activateAt && release.activateAt > new Date() ? 'scheduled' : 'ready';
        const ready = await db.transaction(async (tx) => {
          const run = await lockCurrentReleaseExecution(tx, ctx);
          if (!run || run.cancelRequested) throw new Error('发布执行轮次已失效或已取消');
          const [row] = await tx
            .update(cmsReleases)
            .set({ status, error: null })
            .where(
              and(
                eq(cmsReleases.id, releaseId),
                eq(cmsReleases.status, 'building'),
                eq(cmsReleases.deploymentId, deploymentId),
              ),
            )
            .returning();
          return row;
        });
        if (await ctx.isCancelRequested()) throw new Error('发布任务已取消或被新轮次接管，候选部署未激活');
        const activated =
          ready?.autoActivate && status === 'ready'
            ? await activateCmsRelease(releaseId, release.baseGenerationId, false, ctx, { skipAccessCheck })
            : null;
        return { releaseId, deploymentId, status: activated?.status ?? ready?.status ?? 'cancelled' };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const owned = await db.transaction(async (tx) => {
          const run = await lockCurrentReleaseExecution(tx, ctx);
          if (!run) return false;
          const [deployment] = await tx
            .select({ buildPlan: cmsDeployments.buildPlan })
            .from(cmsDeployments)
            .where(eq(cmsDeployments.id, deploymentId))
            .limit(1);
          const buildPlan = deployment?.buildPlan;
          if (buildPlan) for (const phase of buildPlan.phases) if (phase.status === 'running') phase.status = 'failed';
          await tx
            .update(cmsDeployments)
            .set({ status: 'failed', error: message, ...(buildPlan ? { buildPlan } : {}) })
            .where(and(eq(cmsDeployments.id, deploymentId), eq(cmsDeployments.status, 'building')));
          await tx
            .update(cmsReleases)
            .set({ status: run.cancelRequested ? 'cancelled' : 'failed', error: message })
            .where(
              and(
                eq(cmsReleases.id, releaseId),
                eq(cmsReleases.deploymentId, deploymentId),
                inArray(cmsReleases.status, ['building', 'ready', 'scheduled']),
              ),
            );
          return true;
        });
        if (!owned) return { releaseId, deploymentId, skipped: true, reason: '执行轮次已交接' };
        throw error;
      }
    },
  });
}
