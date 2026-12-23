/** CMS 静态刷新与整站构建（原 cms-static.service.ts）。 */
import { db } from '../../../db';
import { cmsChannels, cmsContents, cmsContentTags } from '../../../db/schema';
import type { CmsSiteRow, CmsChannelRow } from '../../../db/schema';
import logger from '../../../lib/logger';
import { TaskCancelledError } from '../../../lib/task-center';
import { runCmsBuildBatch } from '../cms-build-concurrency';
import { invalidateCmsSiteCaches } from '../cms-cache.service';
import { triggerCdnPurge, triggerCdnPurgeAll } from '../cms-cdn.service';
import { getEffectivelyEnabledCmsChannelIds } from '../cms-channel-visibility.service';
import { cmsGenerationContext, cmsGenerationNow } from '../cms-generation-context';
import { hasCmsPageDynamicAudience } from '../cms-page-blocks';
import {
  renderHomePage,
  renderChannelPage,
  renderDetailPage,
  renderTagPage,
  renderCustomPage,
  channelUrl,
  contentUrl,
  customPagePath,
  listSiteTags,
  generateRssXml,
  countContentBodyPages,
  splitBodyPages,
} from '../cms-render.service';
import { resolveEffectiveCmsSiteRow } from '../cms-site-inheritance.service';
import { resolveCmsSiteOpsSettings } from '../cms-site-settings';
import { cmsStaticTargetKey, isCmsStaticTargetCompleted } from '../cms-static-build-plan';
import { generateSitemapXml, buildRobotsTxt } from './sitemap';
import {
  writeStaticFile,
  deleteStaticFile,
  buildWriteCollector,
  targetWriteCollector,
  pruneOrphanStaticFiles,
} from './storage';
import type { CmsContentPublishSnapshot, CmsStaticMode } from '@zenith/shared/cms';
import { eq, and, gt, inArray, isNull, or, asc, sql } from 'drizzle-orm';

// ─── 增量静态化 ───────────────────────────────────────────────────────────────
const MAX_LIST_PAGES = 50;

/**
 * 栏目实际生效的静态化模式：栏目 `inherit` 时跟随站点，否则覆盖站点设置。
 * 判空返回 true 表示该栏目不产出静态文件（纯动态渲染）。
 */
export function resolveChannelStaticMode(
  site: Pick<CmsSiteRow, 'staticMode'>,
  channel: Pick<CmsChannelRow, 'staticMode'>,
): CmsStaticMode {
  return channel.staticMode === 'inherit' ? site.staticMode : channel.staticMode;
}

/** 栏目是否跳过静态化（纯动态） */
export function isChannelDynamic(
  site: Pick<CmsSiteRow, 'staticMode'>,
  channel: Pick<CmsChannelRow, 'staticMode'>,
): boolean {
  return resolveChannelStaticMode(site, channel) === 'dynamic';
}

/** 站点「发布内容时重建列表页数上限」（0 = 不限制） */
function listPageCap(site: Pick<CmsSiteRow, 'settings'>): number {
  const cap = resolveCmsSiteOpsSettings(site.settings).maxPageOnContentPublish;
  return cap > 0 ? Math.min(cap, MAX_LIST_PAGES) : MAX_LIST_PAGES;
}

export async function refreshHomeStatic(site: CmsSiteRow): Promise<boolean> {
  await invalidateCmsSiteCaches(site.id);
  if (site.staticMode === 'dynamic') return false;
  const { getHomeTakeoverPage } = await import('../cms-pages.service');
  const takeover = await getHomeTakeoverPage(site.id);
  const staticPath = '';
  if (takeover && hasCmsPageDynamicAudience(takeover)) {
    if (cmsGenerationContext()?.candidate) {
      const rendered = await renderHomePage(site, '');
      if (rendered.status !== 200) throw new Error(`动态首页渲染失败（${rendered.status}）`);
    }
    await deleteStaticFile(site.code, staticPath);
    return false;
  }
  const home = await renderHomePage(site, '');
  if (home.status !== 200 || home.dynamicAudience) {
    if (home.status !== 200 && cmsGenerationContext()?.candidate) throw new Error(`候选首页渲染失败（${home.status}）`);
    await deleteStaticFile(site.code, staticPath);
    return false;
  }
  await writeStaticFile(site.code, staticPath, home.html);
  return true;
}

/**
 * 重新生成栏目的全部分页列表（超出的旧分页文件删除）。
 * `pageCap` 用于站点「发布内容时重建列表页数上限」，仅限制本次重建的页数，不影响历史分页清理。
 */
async function regenerateChannelPages(
  site: CmsSiteRow,
  channel: CmsChannelRow,
  pageCap = MAX_LIST_PAGES,
): Promise<number> {
  if (channel.type === 'link') return 0;
  if (isChannelDynamic(site, channel)) {
    if (cmsGenerationContext()?.candidate) {
      const result = await renderChannelPage(site, '', channel, 1);
      if (result.status !== 200) throw new Error(`动态栏目 ${channel.path} 渲染失败（${result.status}）`);
    }
    return 0;
  }
  let generated = 0;
  const first = await renderChannelPage(site, '', channel, 1);
  if (first.status !== 200) {
    if (cmsGenerationContext()?.candidate) throw new Error(`候选栏目 ${channel.path} 渲染失败（${first.status}）`);
    return 0;
  }
  await writeStaticFile(site.code, `${channel.path}/`, first.html);
  generated += 1;
  if (channel.type === 'page') return generated;

  const total = await db.$count(
    cmsContents,
    and(
      eq(cmsContents.siteId, site.id),
      eq(cmsContents.channelId, channel.id),
      eq(cmsContents.status, 'published'),
      isNull(cmsContents.deletedAt),
      isNull(cmsContents.archivedAt),
      or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
    ),
  );
  const totalPages = Math.min(Math.max(1, Math.ceil(total / channel.pageSize)), MAX_LIST_PAGES);
  const buildPages = Math.min(totalPages, Math.max(1, pageCap));
  for (let p = 2; p <= buildPages; p++) {
    const result = await renderChannelPage(site, '', channel, p);
    if (result.status === 200) {
      await writeStaticFile(site.code, `${channel.path}/index_${p}.html`, result.html);
      generated += 1;
    } else if (cmsGenerationContext()?.candidate)
      throw new Error(`候选栏目 ${channel.path}/index_${p}.html 渲染失败（${result.status}）`);
  }
  // 清掉超出当前页数的历史分页
  for (let p = totalPages + 1; p <= MAX_LIST_PAGES; p++) {
    await deleteStaticFile(site.code, `${channel.path}/index_${p}.html`);
  }
  return generated;
}

/**
 * 内容发布/更新/下线后的增量静态化：
 * 详情页 + 所属栏目全部分页 + 首页 + sitemap。
 * 站点或所属栏目为 dynamic 时跳过详情页产物；列表页重建页数受站点 maxPageOnContentPublish 限制。
 */
export async function refreshContentStatic(contentId: number): Promise<void> {
  const [content] = await db.select().from(cmsContents).where(eq(cmsContents.id, contentId)).limit(1);
  if (!content) return;
  const site = await resolveEffectiveCmsSiteRow(content.siteId).catch(() => null);
  if (!site) return;
  if (site.staticMode === 'dynamic') {
    await invalidateCmsSiteCaches(site.id);
    return;
  }
  const [channel] = await db
    .select()
    .from(cmsChannels)
    .where(and(eq(cmsChannels.id, content.channelId)))
    .limit(1);
  if (!channel) return;

  const detailPath = contentUrl('', channel, content);
  // 栏目关闭静态化：清掉可能存在的历史产物后不再生成
  const channelDynamic = isChannelDynamic(site, channel);
  // 归档内容仍保留规范详情页；它只从列表/聚合位消失。过期内容则立即停止生成。
  const isVisible =
    !channelDynamic &&
    content.status === 'published' &&
    !content.deletedAt &&
    (!content.expireAt || content.expireAt > new Date()) &&
    !content.externalLink?.trim();
  const bodyPages = isVisible ? await countContentBodyPages(content, content.siteId) : 1;
  const pageCap = listPageCap(site);
  const purgePaths: string[] = ['sitemap.xml', 'rss.xml'];
  if (isVisible) {
    for (let p = 1; p <= bodyPages; p++) {
      const result = await renderDetailPage(site, '', channel, String(content.slug ?? content.id), p);
      if (result.status === 200) await writeStaticFile(site.code, contentUrl('', channel, content, p), result.html);
    }
  } else {
    await deleteStaticFile(site.code, detailPath);
  }
  // 清理已收缩/下线的多余分页文件（best-effort，窗口 5 页）
  for (let p = Math.max(2, bodyPages + 1); p <= bodyPages + 5; p++) {
    await deleteStaticFile(site.code, contentUrl('', channel, content, p));
  }

  await regenerateChannelPages(site, channel, pageCap);
  await refreshHomeStatic(site);
  // CDN 刷新路径：详情页（含正文分页）+ 栏目列表页 + 首页
  for (let p = 1; p <= bodyPages; p++) {
    purgePaths.push(contentUrl('', channel, content, p));
  }
  purgePaths.push(channelUrl('', channel.path, 1));
  purgePaths.push('');
  await writeStaticFile(site.code, 'sitemap.xml', await generateSitemapXml(site));
  await writeStaticFile(site.code, 'rss.xml', await generateRssXml(site));
  triggerCdnPurge(site, purgePaths);
}

/** 按事务内冻结的路径/版本快照执行内容发布，不依赖已删除行推导旧路径。 */
export async function applyCmsContentPublishSnapshot(
  snapshot: CmsContentPublishSnapshot,
  deletePaths: readonly string[],
): Promise<void> {
  const site = await resolveEffectiveCmsSiteRow(snapshot.siteId).catch(() => null);
  if (!site) throw new TaskCancelledError(`内容 #${snapshot.contentId} 所属站点已删除`, { stale: true });
  const [currentRow] = snapshot.purged
    ? [null]
    : await db.select().from(cmsContents).where(eq(cmsContents.id, snapshot.contentId)).limit(1);
  const current = currentRow ?? null;
  if (!snapshot.purged && (!current || current.version !== snapshot.contentVersion)) {
    throw new TaskCancelledError(
      `内容 #${snapshot.contentId} 发布快照已过期（期望版本 ${snapshot.contentVersion}，当前 ${current?.version ?? 'missing'}）`,
      { stale: true, contentId: snapshot.contentId, expectedVersion: snapshot.contentVersion },
    );
  }
  for (const relPath of [...new Set(deletePaths)].sort()) await deleteStaticFile(site.code, relPath);
  if (site.staticMode === 'dynamic') {
    await invalidateCmsSiteCaches(site.id);
    return;
  }
  if (snapshot.build && current) {
    const [channel] = await db.select().from(cmsChannels).where(eq(cmsChannels.id, snapshot.channelId)).limit(1);
    if (!channel || channel.path !== snapshot.channelPath) {
      throw new TaskCancelledError(`内容 #${snapshot.contentId} 栏目路径快照已过期`, { stale: true });
    }
    // 栏目在快照生成后被切为纯动态：跳过产物生成（旧产物已在上方 deletePaths 清理）
    if (!isChannelDynamic(site, channel)) {
      for (let pageNo = 1; pageNo <= snapshot.paths.length; pageNo++) {
        const rendered = await renderDetailPage(site, '', channel, snapshot.slug, pageNo);
        if (rendered.status !== 200)
          throw new Error(
            `内容 #${snapshot.contentId} 快照路径 ${snapshot.paths[pageNo - 1]} 渲染失败（${rendered.status}）`,
          );
        await writeStaticFile(site.code, snapshot.paths[pageNo - 1], rendered.html);
      }
    }
  }
  // 一次校验全部待刷新栏目是否仍存在（快照生成后可能被删），替代逐个点查
  if (snapshot.refreshChannelIds.length > 0) {
    const existing = await db
      .select({ id: cmsChannels.id })
      .from(cmsChannels)
      .where(inArray(cmsChannels.id, [...snapshot.refreshChannelIds]));
    const existingIds = new Set(existing.map((row) => row.id));
    for (const channelId of snapshot.refreshChannelIds) {
      if (existingIds.has(channelId)) await refreshChannelStatic(channelId);
    }
  }
}

/** 路由层调用：后台不阻塞响应，失败仅记录日志 */
export function triggerContentStaticRefresh(contentId: number): void {
  void import('../cms-publishing.service')
    .then(({ submitCmsContentPublishSideEffect }) => {
      submitCmsContentPublishSideEffect(contentId);
    })
    .catch((err) => logger.error(`[CMS] 内容 ${contentId} 发布任务提交失败`, err));
}

/**
 * 可视化搭建页面增量静态刷新：重写页面路径（isHome 同时重写首页）；停用/删除时移除文件。
 *
 * `removePath` 用于「slug/自定义路径变更」场景 —— 旧产物的路径已不在库里，必须由调用方
 * 显式带上，否则旧 URL 会残留一份可访问的孤儿页面（孤儿清扫只在整站重建时才跑）。
 */
export async function refreshCustomPageStatic(input: {
  siteId: number;
  slug: string;
  isHome: boolean;
  removed?: boolean;
  removePath?: string | null;
}): Promise<void> {
  const site = await resolveEffectiveCmsSiteRow(input.siteId).catch(() => null);
  if (!site) return;
  if (site.staticMode === 'dynamic') {
    await invalidateCmsSiteCaches(site.id);
    return;
  }
  const { getPublishedPageBySlug } = await import('../cms-pages.service');
  const pageRow = input.removed ? null : await getPublishedPageBySlug(site.id, input.slug);
  const previousPath = input.removePath?.trim() || null;
  const targetPath = pageRow ? customPagePath(pageRow) : previousPath || `p/${input.slug}/`;
  // A rename carries both the old path and the current page. Remove the old
  // artifact first, then write the current page; otherwise retries could
  // clean the stale URL but accidentally skip regenerating the new one.
  if (previousPath && pageRow && previousPath !== targetPath) {
    await deleteStaticFile(site.code, previousPath);
  }
  if (pageRow && !hasCmsPageDynamicAudience(pageRow)) {
    const result = await renderCustomPage(site, '', pageRow);
    if (result.status === 200 && !result.dynamicAudience) await writeStaticFile(site.code, targetPath, result.html);
    else await deleteStaticFile(site.code, targetPath);
  } else {
    await deleteStaticFile(site.code, targetPath);
  }
  if (input.isHome) await refreshHomeStatic(site);
  await writeStaticFile(site.code, 'sitemap.xml', await generateSitemapXml(site));
  triggerCdnPurge(site, ['sitemap.xml', targetPath, ...(input.isHome ? [''] : [])]);
}

export function triggerCustomPageStaticRefresh(input: {
  siteId: number;
  slug: string;
  isHome: boolean;
  removed?: boolean;
  removePath?: string | null;
}): void {
  void import('../cms-publishing.service')
    .then(({ submitCmsPagePublishSideEffect }) => {
      submitCmsPagePublishSideEffect(input);
    })
    .catch((err) => logger.error(`[CMS] 搭建页 ${input.slug} 发布任务提交失败`, err));
}

/** 发布中心栏目级重建：栏目全部分页 + 首页 + sitemap/RSS。 */
export async function refreshChannelStatic(channelId: number): Promise<{ pages: number }> {
  const [channel] = await db.select().from(cmsChannels).where(eq(cmsChannels.id, channelId)).limit(1);
  if (!channel) throw new Error(`栏目不存在（id=${channelId}）`);
  const site = await resolveEffectiveCmsSiteRow(channel.siteId).catch(() => null);
  if (!site) throw new Error(`站点不存在（id=${channel.siteId}）`);
  await invalidateCmsSiteCaches(site.id);
  let pages = 0;
  pages += await regenerateChannelPages(site, channel);
  if (await refreshHomeStatic(site)) pages += 1;
  await writeStaticFile(site.code, 'sitemap.xml', await generateSitemapXml(site));
  await writeStaticFile(site.code, 'rss.xml', await generateRssXml(site));
  triggerCdnPurgeAll(site);
  return { pages };
}

// ─── 全量静态化（task-center handler 调用）───────────────────────────────────────
export interface FullBuildProgress {
  processed: number;
  total: number;
  note: string;
  checkpoint: CmsStaticBuildCheckpoint;
}

export interface CmsStaticBuildCheckpoint {
  phase: 'home' | 'channel' | 'content' | 'tag' | 'page' | 'meta';
  lastKey: string;
  lastId: number | null;
}

export interface CmsStaticBuildOptions {
  resumeAfterKey?: string | null;
  /** Only a durable per-target owner can opt into parallel completion. Legacy cursor builds stay serial. */
  targetConcurrency?: number;
  /** A durable target owner must validate every returned path before skipping rendering. */
  runTarget?: (key: string, render: () => Promise<string[]>) => Promise<string[]>;
  /** A matching target can try reuse without preloading the article body. */
  canReuseTarget?: (key: string) => boolean;
}

export async function buildSiteStatic(
  siteId: number,
  onProgress?: (p: FullBuildProgress) => Promise<boolean | void>,
  options?: CmsStaticBuildOptions,
): Promise<{ pages: number; pruned: number }> {
  const written = new Set<string>();
  return buildWriteCollector.run(written, () => buildSiteStaticInner(siteId, written, onProgress, options));
}

async function buildSiteStaticInner(
  siteId: number,
  written: Set<string>,
  onProgress?: (p: FullBuildProgress) => Promise<boolean | void>,
  options?: CmsStaticBuildOptions,
): Promise<{ pages: number; pruned: number }> {
  const effectiveSite = await resolveEffectiveCmsSiteRow(siteId).catch(() => null);
  if (!effectiveSite) throw new Error(`站点不存在（id=${siteId}）`);
  // Candidate validation must render dynamic and inherited-dynamic sites too;
  // keep the frozen site configuration unchanged while building its artifacts.
  const site = cmsGenerationContext()?.candidate ? { ...effectiveSite, staticMode: 'static' as const } : effectiveSite;
  const effectiveChannelIds = await getEffectivelyEnabledCmsChannelIds(siteId);

  const channels = await db
    .select()
    .from(cmsChannels)
    .where(
      and(
        eq(cmsChannels.siteId, siteId),
        eq(cmsChannels.status, 'enabled'),
        effectiveChannelIds.size > 0 ? inArray(cmsChannels.id, [...effectiveChannelIds]) : sql`false`,
      ),
    )
    .orderBy(asc(cmsChannels.id));
  // 构建计划只装载 URL 所需的窄列；正文只在逐篇数分页时按批取，全站 body 不再一次性进入内存
  const contents = await db
    .select({
      id: cmsContents.id,
      slug: cmsContents.slug,
      staticPath: cmsContents.staticPath,
      publishedAt: cmsContents.publishedAt,
      createdAt: cmsContents.createdAt,
      channelId: cmsContents.channelId,
      externalLink: cmsContents.externalLink,
    })
    .from(cmsContents)
    .where(
      and(
        eq(cmsContents.siteId, siteId),
        eq(cmsContents.status, 'published'),
        isNull(cmsContents.deletedAt),
        isNull(cmsContents.archivedAt),
        or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
        effectiveChannelIds.size > 0 ? inArray(cmsContents.channelId, [...effectiveChannelIds]) : sql`false`,
      ),
    )
    .orderBy(asc(cmsContents.id));

  const channelMap = new Map(channels.map((c) => [c.id, c]));
  const siteTags = await listSiteTags(siteId);
  const publicTagRows =
    effectiveChannelIds.size > 0
      ? await db
          .select({ tagId: cmsContentTags.tagId })
          .from(cmsContentTags)
          .innerJoin(cmsContents, eq(cmsContentTags.contentId, cmsContents.id))
          .where(
            and(
              eq(cmsContents.siteId, siteId),
              eq(cmsContents.status, 'published'),
              isNull(cmsContents.deletedAt),
              isNull(cmsContents.archivedAt),
              or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
              inArray(cmsContents.channelId, [...effectiveChannelIds]),
            ),
          )
      : [];
  const publicTagIds = new Set(publicTagRows.map((row) => row.tagId));
  const activeTags = siteTags.filter((t) => publicTagIds.has(t.id)).sort((a, b) => a.id - b.id);
  const { listPublishedPages } = await import('../cms-pages.service');
  const publishedPages = await listPublishedPages(siteId);
  const customPages = publishedPages
    .filter((page) => !page.isHome && (cmsGenerationContext()?.candidate || !hasCmsPageDynamicAudience(page)))
    .sort((a, b) => a.id - b.id);
  // 首页 + 栏目 + 内容 + 标签 + 搭建页；站点级：sitemap/rss/robots
  const total = 1 + channels.length + contents.length + activeTags.length + customPages.length + 3;
  let processed = 0;
  let pages = 0;
  const resumeAfterKey = options?.resumeAfterKey ?? null;
  const skipCompleted = (key: string): boolean => {
    if (!isCmsStaticTargetCompleted(key, resumeAfterKey)) return false;
    processed += 1;
    return true;
  };
  const report = async (note: string, checkpoint: CmsStaticBuildCheckpoint): Promise<boolean> => {
    processed += 1;
    const cancelled = await onProgress?.({ processed, total, note, checkpoint });
    return cancelled === true;
  };

  const runTarget = async (key: string, render: () => Promise<void>): Promise<void> => {
    const generate = async () => {
      const paths = new Set<string>();
      await targetWriteCollector.run(paths, render);
      return [...paths].sort();
    };
    const paths = options?.runTarget ? await options.runTarget(key, generate) : await generate();
    for (const artifact of paths) written.add(artifact);
  };

  const homeKey = cmsStaticTargetKey('~site', 0, 0);
  if (!skipCompleted(homeKey)) {
    await runTarget(homeKey, async () => {
      if (await refreshHomeStatic(site)) pages += 1;
    });
    if (
      await report(`首页已生成`, {
        phase: 'home',
        lastKey: homeKey,
        lastId: null,
      })
    )
      return { pages, pruned: 0 };
  }

  for (const channel of channels) {
    const key = cmsStaticTargetKey('~site', 1, channel.id);
    if (skipCompleted(key)) continue;
    await runTarget(key, async () => {
      pages += await regenerateChannelPages(site, channel);
    });
    if (
      await report(`栏目「${channel.name}」已生成`, {
        phase: 'channel',
        lastKey: key,
        lastId: channel.id,
      })
    )
      return { pages, pruned: 0 };
  }

  const BODY_PAGE_BATCH = 100;
  for (let offset = 0; offset < contents.length; offset += BODY_PAGE_BATCH) {
    const batch = contents.slice(offset, offset + BODY_PAGE_BATCH);
    // 只为需要生成详情页的内容取正文数分页；正文按批进入内存，处理完即释放
    const needBody = batch.filter((row) => {
      const key = cmsStaticTargetKey('~site', 2, row.id);
      if (isCmsStaticTargetCompleted(key, resumeAfterKey) || options?.canReuseTarget?.(key)) return false;
      const channel = channelMap.get(row.channelId);
      return !!channel && !row.externalLink?.trim() && !isChannelDynamic(site, channel);
    });
    const bodyPagesById = new Map<number, number>();
    if (needBody.length > 0) {
      const bodyRows = await db
        .select({ id: cmsContents.id, body: cmsContents.body })
        .from(cmsContents)
        .where(
          inArray(
            cmsContents.id,
            needBody.map((row) => row.id),
          ),
        );
      for (const bodyRow of bodyRows) bodyPagesById.set(bodyRow.id, splitBodyPages(bodyRow.body).length);
    }
    const cancelled = await runCmsBuildBatch(
      batch,
      options?.runTarget && !resumeAfterKey ? (options.targetConcurrency ?? 1) : 1,
      async (row) => {
        const key = cmsStaticTargetKey('~site', 2, row.id);
        if (skipCompleted(key)) return;
        const channel = channelMap.get(row.channelId);
        await runTarget(key, async () => {
          if (channel && !row.externalLink?.trim() && !isChannelDynamic(site, channel)) {
            let bodyPages = bodyPagesById.get(row.id);
            if (bodyPages === undefined) {
              // A matching checkpoint can still need regeneration if the file is missing or invalid.
              const [bodyRow] = await db
                .select({ body: cmsContents.body })
                .from(cmsContents)
                .where(and(eq(cmsContents.siteId, siteId), eq(cmsContents.id, row.id)))
                .limit(1);
              bodyPages = bodyRow ? splitBodyPages(bodyRow.body).length : 1;
            }
            for (let p = 1; p <= bodyPages; p++) {
              const canonical = contentUrl('', channel, row, p);
              // The frozen target plan already resolved its identity and channel. Keep the canonical
              // guard, while avoiding repeated page/static-path/channel routing queries per detail.
              const rendered = await renderDetailPage(
                site,
                '',
                channel,
                String(row.slug ?? row.id),
                p,
                undefined,
                canonical,
              );
              if (rendered.status === 200) {
                await writeStaticFile(site.code, canonical, rendered.html);
                pages += 1;
              } else if (cmsGenerationContext()?.candidate)
                throw new Error(`候选页面 ${canonical} 渲染失败（${rendered.status}）`);
            }
          } else if (channel && !row.externalLink?.trim() && cmsGenerationContext()?.candidate) {
            const rendered = await renderDetailPage(
              site,
              '',
              channel,
              String(row.slug ?? row.id),
              1,
              undefined,
              contentUrl('', channel, row),
            );
            if (rendered.status !== 200) throw new Error(`动态内容 #${row.id} 渲染失败（${rendered.status}）`);
          }
        });
        return report(`内容 ${row.id} 已生成`, {
          phase: 'content',
          lastKey: key,
          lastId: row.id,
        });
      },
    );
    if (cancelled) return { pages, pruned: 0 };
  }

  // 标签聚合页（仅首屏分页；深分页访问时由 hybrid 模式按需回写）
  for (const tag of activeTags) {
    const key = cmsStaticTargetKey('~site', 3, tag.id);
    if (skipCompleted(key)) continue;
    await runTarget(key, async () => {
      const result = await renderTagPage(site, '', tag.slug, 1);
      if (result.status === 200) {
        await writeStaticFile(site.code, `tag/${tag.slug}/`, result.html);
        pages += 1;
      } else if (cmsGenerationContext()?.candidate)
        throw new Error(`候选标签 tag/${tag.slug}/ 渲染失败（${result.status}）`);
    });
    if (
      await report(`标签「${tag.name}」已生成`, {
        phase: 'tag',
        lastKey: key,
        lastId: tag.id,
      })
    )
      return { pages, pruned: 0 };
  }

  // 可视化搭建页面 /p/{slug}/
  for (const page of customPages) {
    const key = cmsStaticTargetKey('~site', 4, page.id);
    if (skipCompleted(key)) continue;
    await runTarget(key, async () => {
      const result = await renderCustomPage(site, '', page);
      if (result.status === 200) {
        if (!result.dynamicAudience) {
          await writeStaticFile(site.code, customPagePath(page), result.html);
          pages += 1;
        }
      } else if (cmsGenerationContext()?.candidate)
        throw new Error(`候选搭建页 ${customPagePath(page)} 渲染失败（${result.status}）`);
    });
    if (
      await report(`搭建页「${page.name}」已生成`, {
        phase: 'page',
        lastKey: key,
        lastId: page.id,
      })
    )
      return { pages, pruned: 0 };
  }

  const sitemapKey = cmsStaticTargetKey('~meta', 0, 1);
  if (!skipCompleted(sitemapKey)) {
    await runTarget(sitemapKey, async () => writeStaticFile(site.code, 'sitemap.xml', await generateSitemapXml(site)));
    if (await report('sitemap.xml 已生成', { phase: 'meta', lastKey: sitemapKey, lastId: 1 }))
      return { pages, pruned: 0 };
  }
  const rssKey = cmsStaticTargetKey('~meta', 0, 2);
  if (!skipCompleted(rssKey)) {
    await runTarget(rssKey, async () => writeStaticFile(site.code, 'rss.xml', await generateRssXml(site)));
    if (await report('rss.xml 已生成', { phase: 'meta', lastKey: rssKey, lastId: 2 })) return { pages, pruned: 0 };
  }
  const robotsKey = cmsStaticTargetKey('~meta', 0, 3);
  if (!skipCompleted(robotsKey)) {
    await runTarget(robotsKey, () => writeStaticFile(site.code, 'robots.txt', buildRobotsTxt(site)));
    if (await report('robots.txt 已生成', { phase: 'meta', lastKey: robotsKey, lastId: 3 }))
      return { pages, pruned: 0 };
  }
  triggerCdnPurgeAll(site);
  // 孤儿清扫：仅在「从头完整跑完」时执行。断点续跑的 written 集合只含续跑段，
  // 直接清扫会把前半程的有效产物当成孤儿删掉，故明确跳过。
  let pruned = 0;
  if (resumeAfterKey == null) {
    pruned = await pruneOrphanStaticFiles(site.code, written);
    if (pruned > 0) logger.info(`[CMS] 站点 ${site.code} 全量重建清理孤儿产物 ${pruned} 个`);
  }
  return { pages, pruned };
}
