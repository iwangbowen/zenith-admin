/** CMS 静态产物时效判定与混合回写安全（原 cms-static.service.ts）。 */
import fs from 'node:fs/promises';
import { db } from '../../../db';
import {
  cmsAds,
  cmsAdSlots,
  cmsChannels,
  cmsContents,
  cmsInteractions,
  cmsPages,
  cmsContentChannels,
  cmsContentTombstones,
  cmsWidgets,
  cmsTags,
  cmsSites,
  cmsPublishArtifacts,
  asyncTasks,
} from '../../../db/schema';
import type { CmsSiteRow } from '../../../db/schema';
import { TaskCancelledError } from '../../../lib/task-center';
import { getEffectivelyEnabledCmsChannelIds } from '../cms-channel-visibility.service';
import { assertAllCmsSiteChannelsAccess } from '../cms-channels.service';
import { hasCmsPageDynamicAudience } from '../cms-page-blocks';
import { contentUrl } from '../cms-render.service';
import { resolveEffectiveCmsSiteRow } from '../cms-site-inheritance.service';
import { assertSiteAccess } from '../cms-sites.service';
import { resolveStaticFile } from '../cms-static-path';
import { resolveChannelStaticMode } from './refresh';
import { eq, and, gt, inArray, isNotNull, lte, or, desc, sql } from 'drizzle-orm';

export async function ensureCmsStaticBuildAccess(siteId: number): Promise<CmsSiteRow> {
  await assertSiteAccess(siteId);
  await assertAllCmsSiteChannelsAccess(siteId);
  return resolveEffectiveCmsSiteRow(siteId);
}

/**
 * Check the database owner of a static path before serving a stale artifact.
 * A publish worker may be delayed or failed, so disk presence alone is not a
 * public-visibility decision.
 */
export async function isCmsStaticArtifactCurrent(siteId: number, siteCode: string, relPath: string): Promise<boolean> {
  const pathKey = relPath.replace(/^\/+|\/+$/g, '').replace(/^index\.html$/i, '');
  const effectiveSite = await resolveEffectiveCmsSiteRow(siteId).catch(() => null);
  if (!effectiveSite) return false;
  const effectiveChannels = await getEffectivelyEnabledCmsChannelIds(siteId);
  const now = new Date();
  const staticFile = resolveStaticFile(siteCode, relPath);
  let generatedAt = 0;
  if (staticFile) {
    try {
      generatedAt = (await fs.stat(staticFile)).mtimeMs;
    } catch {
      return false;
    }
  }
  const [siteRevision] = await db
    .select({ publicRevision: cmsSites.publicRevision })
    .from(cmsSites)
    .where(eq(cmsSites.id, siteId))
    .limit(1);
  if (!siteRevision) return false;
  const artifactPath = pathKey && !pathKey.includes('.') ? `${pathKey}/index.html` : pathKey || 'index.html';
  const [artifact] = await db
    .select({
      publicRevision: cmsPublishArtifacts.publicRevision,
      status: cmsPublishArtifacts.status,
      targetType: cmsPublishArtifacts.targetType,
      taskId: cmsPublishArtifacts.taskId,
    })
    .from(cmsPublishArtifacts)
    .where(and(eq(cmsPublishArtifacts.siteId, siteId), eq(cmsPublishArtifacts.path, artifactPath)))
    .orderBy(
      sql`coalesce(${cmsPublishArtifacts.generatedAt}, ${cmsPublishArtifacts.updatedAt}) desc`,
      desc(cmsPublishArtifacts.id),
    )
    .limit(1);
  // 全站产物代表整个公开快照，revision 必须精确匹配；路径级内容产物改由下面的
  // 归属时间戳判定——此处做全局相等校验会在每次内容发布后误判无关页面失效。
  if (
    artifact &&
    (artifact.status !== 'generated' ||
      (artifact.targetType === 'site' && artifact.publicRevision !== siteRevision.publicRevision))
  )
    return false;
  const aggregateRoute =
    pathKey === '' ||
    pathKey === 'sitemap.xml' ||
    pathKey === 'rss.xml' ||
    pathKey === 'robots.txt' ||
    pathKey.startsWith('tag/');
  if (aggregateRoute && artifact && artifact.publicRevision !== siteRevision.publicRevision) return false;
  if (artifact) {
    const [task] = await db
      .select({ status: asyncTasks.status })
      .from(asyncTasks)
      .where(eq(asyncTasks.id, artifact.taskId))
      .limit(1);
    // A failed/cancelled/in-flight build may have left a subset of files on
    // disk. Do not expose that partial deployment as a current artifact.
    if (!task || task.status !== 'success') return false;
  }
  // A site/theme task is a whole-public-snapshot barrier. Until the task
  // for the current revision succeeds and writes this path, an older
  // path-scoped artifact must not leak the previous site configuration.
  const [fullRevisionTask] = await db
    .select({ status: asyncTasks.status })
    .from(asyncTasks)
    .where(
      and(
        eq(asyncTasks.taskType, 'cms-publish-build'),
        sql`${asyncTasks.payload}->>'siteId' = ${String(siteId)}`,
        sql`(${asyncTasks.payload}->>'targetType') in ('site', 'theme')`,
        sql`case when (${asyncTasks.payload}->>'expectedPublicRevision') ~ '^[0-9]+$' then (${asyncTasks.payload}->>'expectedPublicRevision')::int else null end = ${siteRevision.publicRevision}`,
      ),
    )
    .orderBy(desc(asyncTasks.id))
    .limit(1);
  if (fullRevisionTask) {
    if (fullRevisionTask.status !== 'success') return false;
    if (!artifact || artifact.publicRevision !== siteRevision.publicRevision) return false;
  }
  const generatedDate = new Date(generatedAt);
  const [transitionedContent, transitionedAd, transitionedInteraction] = await Promise.all([
    db
      .select({ id: cmsContents.id })
      .from(cmsContents)
      .where(
        and(
          eq(cmsContents.siteId, siteId),
          or(
            and(
              isNotNull(cmsContents.expireAt),
              gt(cmsContents.expireAt, generatedDate),
              lte(cmsContents.expireAt, now),
            ),
            and(
              isNotNull(cmsContents.topExpireAt),
              gt(cmsContents.topExpireAt, generatedDate),
              lte(cmsContents.topExpireAt, now),
            ),
          ),
        ),
      )
      .limit(1),
    db
      .select({ id: cmsAds.id })
      .from(cmsAds)
      .innerJoin(cmsAdSlots, eq(cmsAds.slotId, cmsAdSlots.id))
      .where(
        and(
          eq(cmsAdSlots.siteId, siteId),
          or(
            and(isNotNull(cmsAds.startAt), gt(cmsAds.startAt, generatedDate), lte(cmsAds.startAt, now)),
            and(isNotNull(cmsAds.endAt), gt(cmsAds.endAt, generatedDate), lte(cmsAds.endAt, now)),
          ),
        ),
      )
      .limit(1),
    db
      .select({ id: cmsInteractions.id })
      .from(cmsInteractions)
      .where(
        and(
          eq(cmsInteractions.siteId, siteId),
          or(
            and(
              isNotNull(cmsInteractions.startAt),
              gt(cmsInteractions.startAt, generatedDate),
              lte(cmsInteractions.startAt, now),
            ),
            and(
              isNotNull(cmsInteractions.endAt),
              gt(cmsInteractions.endAt, generatedDate),
              lte(cmsInteractions.endAt, now),
            ),
          ),
        ),
      )
      .limit(1),
  ]);
  if (transitionedContent.length > 0 || transitionedAd.length > 0 || transitionedInteraction.length > 0) return false;

  const [page] = await db
    .select({
      status: cmsPages.status,
      requiresDynamic: cmsPages.requiresDynamic,
      isHome: cmsPages.isHome,
      path: cmsPages.path,
      blocks: cmsPages.blocks,
      updatedAt: cmsPages.updatedAt,
    })
    .from(cmsPages)
    .where(and(eq(cmsPages.siteId, siteId), pathKey === '' ? eq(cmsPages.isHome, true) : eq(cmsPages.path, pathKey)))
    .limit(1);
  if (page) {
    if (page.status !== 'enabled' || hasCmsPageDynamicAudience(page) || page.updatedAt.getTime() > generatedAt)
      return false;
    const blocks = Array.isArray(page.blocks) ? (page.blocks as Array<{ type?: unknown }>) : [];
    const hasLiveData = blocks.some((block) => block?.type === 'content-list' || block?.type === 'widget-ref');
    if (hasLiveData) {
      const [changedContent, changedWidget] = await Promise.all([
        db
          .select({ id: cmsContents.id })
          .from(cmsContents)
          .where(and(eq(cmsContents.siteId, siteId), gt(cmsContents.updatedAt, generatedDate)))
          .limit(1),
        db
          .select({ id: cmsWidgets.id })
          .from(cmsWidgets)
          .where(and(eq(cmsWidgets.siteId, siteId), gt(cmsWidgets.updatedAt, generatedDate)))
          .limit(1),
      ]);
      if (changedContent.length > 0 || changedWidget.length > 0) return false;
    }
    return true;
  }

  const channelKey =
    pathKey === '' ? null : pathKey.replace(/\/index(?:_\d+)?\.html$/i, '').replace(/\/rss\.xml$/i, '');
  if (channelKey) {
    const [channel] = await db
      .select({
        id: cmsChannels.id,
        status: cmsChannels.status,
        path: cmsChannels.path,
        type: cmsChannels.type,
        staticMode: cmsChannels.staticMode,
        updatedAt: cmsChannels.updatedAt,
      })
      .from(cmsChannels)
      .where(and(eq(cmsChannels.siteId, siteId), eq(cmsChannels.path, channelKey)))
      .limit(1);
    if (channel) {
      const [changedMain, changedExtra] = await Promise.all([
        db
          .select({ id: cmsContents.id })
          .from(cmsContents)
          .where(
            and(
              eq(cmsContents.siteId, siteId),
              eq(cmsContents.channelId, channel.id),
              gt(cmsContents.updatedAt, generatedDate),
            ),
          )
          .limit(1),
        db
          .select({ id: cmsContentChannels.contentId })
          .from(cmsContentChannels)
          .innerJoin(cmsContents, eq(cmsContentChannels.contentId, cmsContents.id))
          .where(
            and(
              eq(cmsContentChannels.channelId, channel.id),
              eq(cmsContents.siteId, siteId),
              gt(cmsContents.updatedAt, generatedDate),
            ),
          )
          .limit(1),
      ]);
      return (
        channel.status === 'enabled' &&
        effectiveChannels.has(channel.id) &&
        channel.type === 'list' &&
        resolveChannelStaticMode(effectiveSite, channel) !== 'dynamic' &&
        channel.updatedAt.getTime() <= generatedAt &&
        changedMain.length === 0 &&
        changedExtra.length === 0
      );
    }
  }

  const basePath = pathKey.replace(/_(\d+)\.html$/i, '.html');
  const fileName = basePath.split('/').pop() ?? '';
  const stem = fileName.replace(/\.html$/i, '');
  const numericId = /^\d+$/.test(stem) ? Number(stem) : null;
  const [exactCustom] = await db
    .select()
    .from(cmsContents)
    .where(and(eq(cmsContents.siteId, siteId), eq(cmsContents.staticPath, basePath)))
    .limit(1);
  const contentCandidates = exactCustom
    ? [exactCustom]
    : await db
        .select()
        .from(cmsContents)
        .where(
          and(
            eq(cmsContents.siteId, siteId),
            numericId != null ? eq(cmsContents.id, numericId) : eq(cmsContents.slug, stem),
          ),
        )
        .limit(2);
  const channels =
    contentCandidates.length > 0
      ? await db
          .select({
            id: cmsChannels.id,
            path: cmsChannels.path,
            type: cmsChannels.type,
            detailPathRule: cmsChannels.detailPathRule,
            staticMode: cmsChannels.staticMode,
          })
          .from(cmsChannels)
          .where(
            inArray(
              cmsChannels.id,
              contentCandidates.map((candidate) => candidate.channelId),
            ),
          )
      : [];
  const channelById = new Map(channels.map((channel) => [channel.id, channel]));
  const requestedPage = /_(\d+)\.html$/i.exec(pathKey);
  const content = contentCandidates.find((candidate) => {
    const channel = channelById.get(candidate.channelId);
    if (
      !channel ||
      !effectiveChannels.has(channel.id) ||
      channel.type !== 'list' ||
      resolveChannelStaticMode(effectiveSite, channel) === 'dynamic'
    )
      return false;
    if (candidate.updatedAt.getTime() > generatedAt) return false;
    const canonical = candidate.staticPath ?? contentUrl('', channel, candidate);
    const canonicalKey = canonical.replace(/^\/+/, '');
    const expected = requestedPage ? `${canonicalKey.replace(/\.html$/i, '')}_${requestedPage[1]}.html` : canonicalKey;
    return expected === pathKey;
  });
  if (content) {
    return (
      content.status === 'published' &&
      content.deletedAt == null &&
      (content.expireAt == null || content.expireAt > now) &&
      effectiveChannels.has(content.channelId) &&
      !content.externalLink?.trim()
    );
  }
  if (aggregateRoute) {
    const [changedContent, changedChannel, changedPage, changedTombstone] = await Promise.all([
      db
        .select({ id: cmsContents.id })
        .from(cmsContents)
        .where(and(eq(cmsContents.siteId, siteId), gt(cmsContents.updatedAt, generatedDate)))
        .limit(1),
      db
        .select({ id: cmsChannels.id })
        .from(cmsChannels)
        .where(and(eq(cmsChannels.siteId, siteId), gt(cmsChannels.updatedAt, generatedDate)))
        .limit(1),
      db
        .select({ id: cmsPages.id })
        .from(cmsPages)
        .where(and(eq(cmsPages.siteId, siteId), gt(cmsPages.updatedAt, generatedDate)))
        .limit(1),
      db
        .select({ id: cmsContentTombstones.id })
        .from(cmsContentTombstones)
        .where(and(eq(cmsContentTombstones.siteId, siteId), gt(cmsContentTombstones.deletedAt, generatedDate)))
        .limit(1),
    ]);
    if (changedContent.length > 0 || changedChannel.length > 0 || changedPage.length > 0 || changedTombstone.length > 0)
      return false;
  }
  if (aggregateRoute && pathKey.startsWith('tag/')) {
    const tagSlug = pathKey
      .slice('tag/'.length)
      .replace(/\/index(?:_\d+)?\.html$/i, '')
      .replace(/\/+$/, '');
    const [tag] = await db
      .select({ id: cmsTags.id })
      .from(cmsTags)
      .where(and(eq(cmsTags.siteId, siteId), eq(cmsTags.slug, tagSlug)))
      .limit(1);
    if (!tag) return false;
  }
  // A disk file without a current database owner is an orphan. Never serve
  // it merely because a legacy task left it behind; hybrid mode will SSR
  // the request and a subsequent publish can recreate the artifact.
  return aggregateRoute ? true : false;
}

/** Reject a hybrid write when any public owner changed while SSR was running. */
export async function assertCmsHybridWriteSafe(siteId: number, startedAt: Date): Promise<void> {
  const [site, changedContent, changedChannel, changedPage, changedWidget] = await Promise.all([
    db.select({ updatedAt: cmsSites.updatedAt }).from(cmsSites).where(eq(cmsSites.id, siteId)).limit(1),
    db
      .select({ id: cmsContents.id })
      .from(cmsContents)
      .where(and(eq(cmsContents.siteId, siteId), gt(cmsContents.updatedAt, startedAt)))
      .limit(1),
    db
      .select({ id: cmsChannels.id })
      .from(cmsChannels)
      .where(and(eq(cmsChannels.siteId, siteId), gt(cmsChannels.updatedAt, startedAt)))
      .limit(1),
    db
      .select({ id: cmsPages.id })
      .from(cmsPages)
      .where(and(eq(cmsPages.siteId, siteId), gt(cmsPages.updatedAt, startedAt)))
      .limit(1),
    db
      .select({ id: cmsWidgets.id })
      .from(cmsWidgets)
      .where(and(eq(cmsWidgets.siteId, siteId), gt(cmsWidgets.updatedAt, startedAt)))
      .limit(1),
  ]);
  if (
    !site[0] ||
    site[0].updatedAt > startedAt ||
    changedContent.length > 0 ||
    changedChannel.length > 0 ||
    changedPage.length > 0 ||
    changedWidget.length > 0
  ) {
    throw new TaskCancelledError('SSR 期间公开数据发生变化，放弃 hybrid 静态回写', {
      stale: true,
      siteId,
    });
  }
}
