import { cmsGenerationNow } from './cms-generation-context';
import { memoCmsBuild } from './cms-build-context';
import { eq, and, desc, gt, isNull, inArray, or } from 'drizzle-orm';
import { db } from '../../db';
import { cmsChannels, cmsTags, cmsContents } from '../../db/schema';
import type { CmsSiteRow, CmsChannelRow, CmsContentRow, CmsTagRow } from '../../db/schema';
import { buildWhere } from '../../lib/where-helpers';
import { getBuiltinThemeFallback } from '../../cms/themes/registry';
import { type CmsPageMember } from './cms-page-vip';
import { loadCmsListModelFieldDefs } from './cms-model-field-values';
import { channelUrl, tagUrl, contentUrl, customPageUrl } from './cms-urls';
import { buildCmsLinkResolver } from './cms-link.service';
import { buildCmsPagination } from './cms-render-pagination';
import { listPublishedContentsByTag, findPublishedContentByStaticPath } from './cms-contents.service';
import { cmsContentListColumns, listSummaryOf } from './cms-content-columns';
import { resolveCmsContentRows } from './cms-resource-refs.service';
import { stripHtml } from './cms-search.service';
import { getEffectivelyEnabledCmsChannelIds } from './cms-channel-visibility.service';
import {
  buildBaseContext,
  mergeSeo,
  renderDoc,
  siteOrigin,
  splitBodyPages,
  toContentItem,
  type RenderResult,
} from './render-assets';
import {
  FALLBACK_URL_CHANNEL,
  loadChannelPathMap,
  renderChannelPage,
  renderCustomPage,
  renderDetailPage,
  renderHomePage,
  renderInteractionPage,
  renderNotFound,
} from './page-renderers';

export async function findChannelByPath(siteId: number, path: string): Promise<CmsChannelRow | null> {
  return memoCmsBuild(`channel-path:${siteId}:${path}`, async () => {
    const [row] = await db
      .select()
      .from(cmsChannels)
      .where(and(eq(cmsChannels.siteId, siteId), eq(cmsChannels.path, path), eq(cmsChannels.status, 'enabled')))
      .limit(1);
    return row && (await getEffectivelyEnabledCmsChannelIds(siteId)).has(row.id) ? row : null;
  });
}

/** 归档目录最多占 3 段（date 规则的 年/月/日） */
const MAX_ARCHIVE_SEGMENTS = 3;

/**
 * 按最长前缀查找栏目：详情页目录可能带归档段（`news/2026/7/5`），
 * 逐级剥离尾段重试。同名子栏目真实存在时会先命中子栏目，语义正确。
 */
export async function findChannelByPathPrefix(siteId: number, dir: string): Promise<CmsChannelRow | null> {
  const segments = dir.split('/');
  const minLength = Math.max(1, segments.length - MAX_ARCHIVE_SEGMENTS);
  for (let length = segments.length; length >= minLength; length--) {
    const hit = await findChannelByPath(siteId, segments.slice(0, length).join('/'));
    if (hit) return hit;
  }
  return null;
}
/** 内容正文分页数（静态化生成 _n.html 时使用目标行的本地快照） */
export async function countContentBodyPages(
  row: Pick<CmsContentRow, 'body' | 'extend' | 'mappingSourceId'>,
  _siteId: number,
): Promise<number> {
  return splitBodyPages(row.body).length;
}
// ─── 标签聚合页 ───────────────────────────────────────────────────────────────
export async function findTagBySlug(siteId: number, slug: string): Promise<CmsTagRow | null> {
  const [row] = await db
    .select()
    .from(cmsTags)
    .where(and(eq(cmsTags.siteId, siteId), eq(cmsTags.slug, slug)))
    .limit(1);
  return row ?? null;
}

/** 站点全部标签（静态化/sitemap 用） */
export async function listSiteTags(siteId: number): Promise<CmsTagRow[]> {
  return db.select().from(cmsTags).where(eq(cmsTags.siteId, siteId));
}

export async function renderTagPage(
  site: CmsSiteRow,
  baseUrl: string,
  slug: string,
  page: number,
): Promise<RenderResult> {
  const theme = getBuiltinThemeFallback(site.theme);
  const tag = await findTagBySlug(site.id, slug);
  if (!tag) return renderNotFound(site, baseUrl, tagUrl('', slug, page));
  const seo = mergeSeo(site, {
    title: `标签：${tag.name} - ${site.title?.trim() || site.name}`,
    keywords: tag.name,
    pathForCanonical: tagUrl('', slug, page),
  });
  const base = await buildBaseContext(site, baseUrl, seo);
  const pageSize = 20;
  const { total, rows } = await listPublishedContentsByTag(site.id, tag.id, page, pageSize);
  if (page > 1 && rows.length === 0) return renderNotFound(site, baseUrl, tagUrl('', slug, page));
  const channelPathMap = await loadChannelPathMap(site.id);
  const resolveLink = await buildCmsLinkResolver(
    site.id,
    baseUrl,
    rows.map((r) => r.externalLink),
  );
  const tagFieldDefs = await loadCmsListModelFieldDefs(rows);
  const props = {
    ...base,
    tag: { name: tag.name, slug: tag.slug, contentCount: tag.contentCount },
    breadcrumbs: [
      { name: '首页', url: `${baseUrl}/` },
      { name: `标签：${tag.name}`, url: tagUrl(baseUrl, slug, 1) },
    ],
    items: rows.map((r) =>
      toContentItem(r, baseUrl, channelPathMap.get(r.channelId) ?? FALLBACK_URL_CHANNEL, resolveLink, tagFieldDefs),
    ),
    pagination: buildCmsPagination({
      page,
      pageSize,
      total,
      makeUrl: (p) => tagUrl(baseUrl, slug, p),
    }),
  };
  const html = renderDoc(theme.templates.tag, props);
  return { status: 200, html, kind: 'list' };
}

// ─── RSS 2.0 ─────────────────────────────────────────────────────────────────
function rssEscape(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** 生成站点或栏目 RSS（最新 50 条已发布内容） */
export async function generateRssXml(site: CmsSiteRow, channel?: CmsChannelRow | null): Promise<string> {
  const origin = siteOrigin(site) ?? '';
  const effectiveChannelIds = await getEffectivelyEnabledCmsChannelIds(site.id);
  if (channel && !effectiveChannelIds.has(channel.id)) {
    return '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel></channel></rss>';
  }
  const rows = await resolveCmsContentRows(
    await db
      .select(cmsContentListColumns)
      .from(cmsContents)
      .where(
        buildWhere(
          eq(cmsContents.siteId, site.id),
          ...(channel ? [eq(cmsContents.channelId, channel.id)] : []),
          eq(cmsContents.status, 'published'),
          isNull(cmsContents.deletedAt),
          isNull(cmsContents.archivedAt),
          or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
          inArray(cmsContents.channelId, [...effectiveChannelIds]),
        ),
      )
      .orderBy(desc(cmsContents.publishedAt), desc(cmsContents.id))
      .limit(50),
    site.id,
  );
  const channelPathMap = await loadChannelPathMap(site.id);
  const resolveLink = await buildCmsLinkResolver(
    site.id,
    origin,
    rows.map((r) => r.externalLink),
  );
  const feedTitle = channel ? `${channel.name} - ${site.name}` : site.title?.trim() || site.name;
  const feedLink = channel ? `${origin}${channelUrl('', channel.path, 1)}` : `${origin}/`;
  const items = rows
    .map((row) => {
      const rawLink = row.externalLink?.trim();
      const link = rawLink
        ? resolveLink(rawLink)?.url
        : `${origin}${contentUrl('', channelPathMap.get(row.channelId) ?? FALLBACK_URL_CHANNEL, row)}`;
      if (!link) return null;
      const description = listSummaryOf(row, 300);
      return [
        '    <item>',
        `      <title>${rssEscape(row.title)}</title>`,
        `      <link>${rssEscape(link)}</link>`,
        `      <guid isPermaLink="false">cms-content-${row.id}</guid>`,
        description ? `      <description>${rssEscape(stripHtml(description).slice(0, 300))}</description>` : '',
        row.publishedAt ? `      <pubDate>${new Date(row.publishedAt).toUTCString()}</pubDate>` : '',
        '    </item>',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .filter((item): item is string => item !== null)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${rssEscape(feedTitle)}</title>`,
    `    <link>${rssEscape(feedLink)}</link>`,
    `    <description>${rssEscape(site.description ?? feedTitle)}</description>`,
    items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

// ─── URL 解析：站内相对路径 → 渲染 ───────────────────────────────────────────────
/**
 * 解析并渲染站内路径（不含 search/rss，由前台路由单独处理）。
 * 约定：'' 首页；'{path}/' 栏目页1；'{path}/index_{n}.html' 栏目页n；
 * '{path}/{idOrSlug}.html' 详情；'tag/{slug}/' 与 'tag/{slug}/index_{n}.html' 标签页。
 */
/** 站内路径分发渲染；templateOverride = 预览态「模板试穿」参数（仅列表/详情页生效，非法名忽略） */
export async function renderSitePath(
  site: CmsSiteRow,
  baseUrl: string,
  rawPath: string,
  templateOverride?: string | null,
  viewer?: { member?: CmsPageMember },
): Promise<RenderResult> {
  const cleaned = rawPath.replace(/^\/+|\/+$/g, '');
  if (cleaned === '' || cleaned === 'index.html') {
    return renderHomePage(site, baseUrl, viewer);
  }

  // 标签聚合页
  const tagMatch = /^tag\/([^/]+)(?:\/(?:index_(\d+)\.html)?)?$/.exec(cleaned);
  if (tagMatch) {
    return renderTagPage(site, baseUrl, tagMatch[1], Number(tagMatch[2] ?? 1));
  }

  // 可视化搭建页面 /p/{slug}/
  const pageMatch2 = /^p\/([a-z0-9-]+)(?:\/(?:index\.html)?)?$/.exec(cleaned);
  if (pageMatch2) {
    const { getPublishedPageBySlug } = await import('./cms-pages.service');
    const pageRow = await getPublishedPageBySlug(site.id, pageMatch2[1]);
    if (!pageRow) return renderNotFound(site, baseUrl, `/${cleaned}`);
    // 设了自定义路径后，默认路径跳转到规范 URL：既不产生重复内容，旧链接也不断
    if (pageRow.path) return { status: 302, location: customPageUrl(baseUrl, pageRow) };
    return renderCustomPage(site, baseUrl, pageRow, { member: viewer?.member });
  }

  // 搭建页自定义访问路径：置于栏目/详情解析之前，保证运营指定的路径确定性命中
  // （与栏目路径的冲突在保存时已双向拦截，此处不会误吞栏目）
  {
    const { getPublishedPageByPath } = await import('./cms-pages.service');
    const pageRow = await getPublishedPageByPath(site.id, cleaned);
    if (pageRow) return renderCustomPage(site, baseUrl, pageRow, { member: viewer?.member });
  }

  // Custom content paths cannot be recovered from a channel prefix. Resolve
  // them exactly before trying the conventional `{channel}/{slug}.html`
  // parser, including the `_N.html` body-page suffix.
  const customContent = await findPublishedContentByStaticPath(site.id, cleaned);
  if (customContent) {
    const [channel] = await db
      .select()
      .from(cmsChannels)
      .where(
        and(
          eq(cmsChannels.id, customContent.content.channelId),
          eq(cmsChannels.siteId, site.id),
          eq(cmsChannels.status, 'enabled'),
        ),
      )
      .limit(1);
    if (channel) {
      return renderDetailPage(
        site,
        baseUrl,
        channel,
        String(customContent.content.slug ?? customContent.content.id),
        customContent.bodyPage,
        templateOverride,
        cleaned,
      );
    }
  }

  // 前台统一互动问卷页 /interaction/{code}/
  const interactionMatch = /^interaction\/([a-z0-9-]+)(?:\/(?:index\.html)?)?$/.exec(cleaned);
  if (interactionMatch) {
    return renderInteractionPage(site, baseUrl, interactionMatch[1]);
  }

  if (cleaned.endsWith('.html')) {
    const segments = cleaned.split('/');
    const file = segments.pop()!;
    const dir = segments.join('/');
    const pageMatch = /^index_(\d+)\.html$/.exec(file);
    if (pageMatch) {
      if (!dir) return renderNotFound(site, baseUrl, `/${cleaned}`);
      const channel = await findChannelByPath(site.id, dir);
      if (!channel) return renderNotFound(site, baseUrl, `/${cleaned}`);
      return renderChannelPage(site, baseUrl, channel, Number(pageMatch[1]), templateOverride);
    }
    if (!dir) return renderNotFound(site, baseUrl, `/${cleaned}`);
    // 详情页目录可能带归档段（如 news/2026/7/5），栏目路径按最长前缀匹配后逐级剥离；
    // 真实存在同名子栏目时先命中子栏目，语义正确。
    const detail = await findChannelByPathPrefix(site.id, dir);
    if (!detail) return renderNotFound(site, baseUrl, `/${cleaned}`);
    const fileBase = file.slice(0, -'.html'.length);
    // 正文多页：{idOrSlug}_{n}.html（slug 不含下划线，无歧义）
    const bodyPageMatch = /^(.+)_(\d+)$/.exec(fileBase);
    if (bodyPageMatch && Number(bodyPageMatch[2]) >= 2) {
      return renderDetailPage(
        site,
        baseUrl,
        detail,
        bodyPageMatch[1],
        Number(bodyPageMatch[2]),
        templateOverride,
        cleaned,
      );
    }
    return renderDetailPage(site, baseUrl, detail, fileBase, 1, templateOverride, cleaned);
  }

  const channel = await findChannelByPath(site.id, cleaned);
  if (!channel) return renderNotFound(site, baseUrl, `/${cleaned}`);
  return renderChannelPage(site, baseUrl, channel, 1, templateOverride);
}
