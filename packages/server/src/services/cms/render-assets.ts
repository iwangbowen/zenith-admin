import { buildCmsTelemetryContext } from './cms-telemetry-render';
import { isCmsFrozenBuild, memoCmsBuild } from './cms-build-context';
import { frozenCmsImageAttributes } from './cms-frozen-media';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from '../../cms/themes/render-server';
import { eq, and, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { cmsChannels, cmsModels, cmsSites, cmsDeployments } from '../../db/schema';
import type { CmsSiteRow, CmsChannelRow } from '../../db/schema';
import { formatNullableDateTime } from '../../lib/datetime';
import {
  getBuiltinThemeFallback,
  resolveListTemplate,
  resolveDetailTemplate,
  resolveThemeConfig,
} from '../../cms/themes/registry';
import type {
  CmsBaseContext,
  CmsNavItem,
  CmsSeo,
  CmsContentItem,
  CmsPagination,
  CmsBreadcrumb,
  CmsChannelInfo,
} from '../../cms/themes/types';
import { buildSiteThemeCss } from '../../cms/themes/theme-css';
import { getIslandsAsset, type IslandsAsset } from '../../cms/themes/islands-asset';
import { resolveStaticFile } from './cms-static-path';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildCmsListModelFieldValues, type CmsListModelFieldDefs } from './cms-model-field-values';
import { listCmsChannelTree } from './cms-channels.service';
import { channelUrl, contentUrl, type CmsUrlChannel } from './cms-urls';
import { buildCmsLinkResolver, resolveCmsLink, type CmsLinkResolver } from './cms-link.service';
import { cmsDeliverySnapshot, cmsGenerationContext } from './cms-generation-context';
import { stampCmsDeliveryMarkers } from './cms-delivery-markers';
import { buildCmsPagination } from './cms-render-pagination';
import { listSummaryOf, type CmsContentListRow } from './cms-content-columns';
import { resolveCmsResourcePayload } from './cms-resource-refs.service';
import { listEnabledFriendLinks, listEnabledFriendLinkGroups } from './cms-friend-links.service';
import { getActiveAds } from './cms-ads.service';
import { resolveCmsThemeSlotsForRender } from './cms-widgets.service';
import type { CmsChannel, CmsSiteTemplateDefaults } from '@zenith/shared/cms';
import { isCmsGenerationRead } from './cms-generation-context';

// ─── URL 规则（站点内相对路径，静态文件名与之一一对应）──────────────────────────
export { channelUrl, tagUrl, contentUrl, customPageUrl, customPagePath } from './cms-urls';
export type { CmsUrlChannel } from './cms-urls';

/** 正文分页拆分：编辑器插入 <p>[分页]</p>（兼容 <!-- pagebreak --> 与 <hr data-page-break>） */
const PAGE_BREAK_RE =
  /<p[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*\[分页\](?:\s|&nbsp;|<br\s*\/?>)*<\/p>|<!--\s*pagebreak\s*-->|<hr[^>]*data-page-break[^>]*\/?>/gi;
export const SEARCH_PAGE_SIZE = 10;

export function splitBodyPages(body: string | null | undefined): string[] {
  if (!body) return [''];
  const parts = body
    .split(PAGE_BREAK_RE)
    .map((p) => p.trim())
    .filter((p) => p !== '');
  return parts.length > 0 ? parts : [body];
}

/** 站点绝对地址前缀（canonical / sitemap 用）；未绑定域名返回 null */
export function siteOrigin(site: CmsSiteRow): string | null {
  if (!site.domain) return null;
  const protocol = (site.settings as Record<string, unknown> | null)?.protocol === 'http' ? 'http' : 'https';
  return `${protocol}://${site.domain}`;
}

// ─── 渲染结果 ─────────────────────────────────────────────────────────────────
export type RenderResult =
  | {
      status: 200;
      html: string;
      kind: 'home' | 'list' | 'page' | 'detail' | 'search';
      contentId?: number;
      pageId?: number;
      channelId?: number;
      dynamicAudience?: boolean;
    }
  | { status: 404; html: string; kind: 'notFound' }
  | { status: 302; location: string };

export function renderDoc<P extends object>(component: ComponentType<P>, props: P): string {
  return stampCmsDeliveryMarkers(
    '<!DOCTYPE html>' + renderToStaticMarkup(createElement(component, props)),
    cmsDeliverySnapshot(),
  );
}

// ─── 模板解析链 ───────────────────────────────────────────────────────────────
/** 站点 settings.defaultTemplates */
function siteTemplateDefaults(site: CmsSiteRow): CmsSiteTemplateDefaults {
  const settings = site.settings as Record<string, unknown> | null;
  return (settings?.defaultTemplates ?? {}) as CmsSiteTemplateDefaults;
}

// 模型 id → code 内存缓存（detailByModel 解析用；模型极少变动）
let modelCodeCache: { map: Map<number, string>; loadedAt: number } | null = null;
const MODEL_CACHE_TTL_MS = 30_000;

async function getModelCode(modelId: number): Promise<string | null> {
  if (isCmsGenerationRead()) {
    return memoCmsBuild(`model-code:${modelId}`, async () => {
      const [row] = await db.select({ code: cmsModels.code }).from(cmsModels).where(eq(cmsModels.id, modelId)).limit(1);
      return row?.code ?? null;
    });
  }
  if (!modelCodeCache || Date.now() - modelCodeCache.loadedAt > MODEL_CACHE_TTL_MS) {
    const rows = await db.select({ id: cmsModels.id, code: cmsModels.code }).from(cmsModels);
    modelCodeCache = { map: new Map(rows.map((r) => [r.id, r.code])), loadedAt: Date.now() };
  }
  return modelCodeCache.map.get(modelId) ?? null;
}

/** 列表模板：试穿参数（预览态） → 栏目 → 站点默认 → 主题默认 */
export function resolveListComponent(site: CmsSiteRow, channel: CmsChannelRow, templateOverride?: string | null) {
  const theme = getBuiltinThemeFallback(site.theme);
  const name = templateOverride || null || channel.listTemplate || siteTemplateDefaults(site).list || null;
  return { component: resolveListTemplate(theme, name), templateCode: name };
}

/**
 * 详情模板：试穿参数（预览态） → 内容覆盖 → 栏目详情模板
 * → 站点默认.detailByModel[模型] → 站点默认详情模板 → 主题默认
 *
 * 栏目级不做「按模型细分」：详情页只在内容主栏目下可达（getPublishedContent 锁 channelId），
 * 而内容 modelId 恒等于其主栏目的 modelId，栏目内模型唯一，按模型细分退化为
 * channel.detailTemplate 的重复槽位。站点默认跨栏目生效，模型有区分度，故保留。
 */
export async function resolveDetailComponent(
  site: CmsSiteRow,
  channel: CmsChannelRow,
  contentTemplate?: string | null,
  contentModelId?: number | null,
  templateOverride?: string | null,
) {
  const theme = getBuiltinThemeFallback(site.theme);
  let name = templateOverride || null || contentTemplate || channel.detailTemplate || null;
  if (!name) {
    const modelId = contentModelId ?? channel.modelId;
    const modelCode = modelId ? await getModelCode(modelId) : null;
    const siteCfg = siteTemplateDefaults(site);
    name = (modelCode ? (siteCfg.detailByModel?.[modelCode] ?? null) : null) || siteCfg.detail || null;
  }
  return { component: resolveDetailTemplate(theme, name), templateCode: name };
}

// ─── 上下文组装 ───────────────────────────────────────────────────────────────
async function navFromTree(tree: CmsChannel[], baseUrl: string, siteId: number): Promise<CmsNavItem[]> {
  const rawLinks: string[] = [];
  const collect = (nodes: CmsChannel[]) => {
    for (const node of nodes) {
      if (node.type === 'link' && node.linkUrl) rawLinks.push(node.linkUrl);
      if (node.children?.length) collect(node.children);
    }
  };
  collect(tree);
  const resolveLink = await buildCmsLinkResolver(siteId, baseUrl, rawLinks);
  const walk = (nodes: CmsChannel[]): CmsNavItem[] =>
    nodes
      .filter((n) => n.visible)
      .map((n) => {
        const resolved = n.type === 'link' ? resolveLink(n.linkUrl) : null;
        return {
          id: n.id,
          name: n.name,
          url: n.type === 'link' ? (resolved?.url ?? '#') : channelUrl(baseUrl, n.path, 1),
          target:
            n.type === 'link' ? (resolved?.isExternal ? ('_blank' as const) : ('_self' as const)) : ('_self' as const),
          ...(n.children && n.children.length > 0 ? { children: walk(n.children) } : {}),
        };
      });
  return walk(tree);
}

export function mergeSeo(site: CmsSiteRow, overrides: Partial<CmsSeo> & { pathForCanonical?: string }): CmsSeo {
  const origin = siteOrigin(site);
  const settings = (site.settings ?? {}) as Record<string, unknown>;
  const siteTitle = site.title?.trim() || site.name;
  const title = overrides.title?.trim() || siteTitle;
  const description = overrides.description?.trim() || site.description?.trim() || '';
  const canonical =
    origin && overrides.pathForCanonical !== undefined ? `${origin}${overrides.pathForCanonical}` : null;
  const image = overrides.ogImage ?? site.logo ?? null;
  const imageAbsolute = image && origin && image.startsWith('/') ? `${origin}${image}` : image;
  const twitterCard = settings.twitterCard === 'summary' ? 'summary' : 'summary_large_image';
  const twitterSite =
    typeof settings.twitterSite === 'string' && settings.twitterSite.trim() ? settings.twitterSite.trim() : null;
  const defaultImageAlt =
    typeof settings.socialImageAlt === 'string' && settings.socialImageAlt.trim()
      ? settings.socialImageAlt.trim()
      : site.name;
  return {
    pagePath: overrides.pathForCanonical ?? overrides.pagePath ?? '/',
    title,
    keywords: overrides.keywords?.trim() || site.keywords?.trim() || '',
    description,
    canonical,
    ogTitle: overrides.ogTitle?.trim() || title,
    ogDescription: overrides.ogDescription?.trim() || description,
    ogImage: imageAbsolute,
    ogImageAlt: overrides.ogImageAlt ?? (imageAbsolute ? defaultImageAlt : null),
    ogType: overrides.ogType ?? 'website',
    ogUrl: overrides.ogUrl ?? canonical,
    ogSiteName: overrides.ogSiteName ?? site.name,
    articlePublishedTime: overrides.articlePublishedTime ?? null,
    articleModifiedTime: overrides.articleModifiedTime ?? null,
    articleAuthor: overrides.articleAuthor ?? null,
    twitterCard: overrides.twitterCard ?? twitterCard,
    twitterSite: overrides.twitterSite ?? twitterSite,
    twitterCreator: overrides.twitterCreator ?? null,
    twitterTitle: overrides.twitterTitle?.trim() || overrides.ogTitle?.trim() || title,
    twitterDescription: overrides.twitterDescription?.trim() || overrides.ogDescription?.trim() || description,
    twitterImage: overrides.twitterImage ?? imageAbsolute,
    twitterImageAlt: overrides.twitterImageAlt ?? overrides.ogImageAlt ?? (imageAbsolute ? defaultImageAlt : null),
    jsonLd: overrides.jsonLd ?? null,
  };
}

export async function buildBaseContext(
  site: CmsSiteRow,
  baseUrl: string,
  seo: CmsSeo,
  analyticsContentId?: number,
  analyticsChannelId?: number,
): Promise<CmsBaseContext> {
  if (!isCmsFrozenBuild()) return buildBaseContextUncached(site, baseUrl, seo, analyticsContentId, analyticsChannelId);
  const common = await memoCmsBuild(`render-base:${site.id}:${baseUrl}`, () =>
    buildBaseContextUncached(site, baseUrl, seo),
  );
  // Templates receive independent props; page-specific SEO and telemetry never enter the shared memo.
  const base = structuredClone(common);
  return {
    ...base,
    seo: await resolveCmsResourcePayload(seo, site.id),
    telemetry: await buildCmsTelemetryContext(site, seo, analyticsContentId, undefined, analyticsChannelId),
    analytics: base.analytics
      ? { ...base.analytics, ...(analyticsContentId ? { contentId: analyticsContentId } : {}) }
      : null,
  };
}

async function buildBaseContextUncached(
  site: CmsSiteRow,
  baseUrl: string,
  seo: CmsSeo,
  analyticsContentId?: number,
  analyticsChannelId?: number,
): Promise<CmsBaseContext> {
  const [tree, friendLinks, friendLinkGroups, ads, langAlternates, assets, themeSlots] = await Promise.all([
    listCmsChannelTree({ siteId: site.id, status: 'enabled' }, { skipAccessCheck: true }),
    listEnabledFriendLinks(site.id, baseUrl),
    listEnabledFriendLinkGroups(site.id, baseUrl),
    getActiveAds(site.id, baseUrl),
    buildLangAlternates(site),
    resolveThemeAssets(site, baseUrl),
    resolveCmsThemeSlotsForRender(site.id, site.theme, baseUrl),
  ]);
  const analyticsSiteKey = (site.settings as Record<string, unknown> | null)?.analyticsSiteKey;
  const generation = cmsGenerationContext();
  const [deployment] = generation?.generationId
    ? await db
        .select({ releaseId: cmsDeployments.releaseId })
        .from(cmsDeployments)
        .where(eq(cmsDeployments.id, generation.generationId))
        .limit(1)
    : [];
  // 站点 logo/favicon/主题配置、广告、友链都以素材句柄存储，
  // 整块上下文统一解析一次，避免逐个模板忘记解析而渲染出 cms-res:// 裸串
  const nav = await navFromTree(tree, baseUrl, site.id);
  const themeConfig = resolveThemeConfig(site.theme, site.settings as Record<string, unknown> | null);
  if (typeof themeConfig.bannerLink === 'string') {
    themeConfig.bannerLink = (await resolveCmsLink(site.id, baseUrl, themeConfig.bannerLink))?.url ?? '';
  }
  return resolveCmsResourcePayload(
    {
      site: {
        id: site.id,
        code: site.code,
        name: site.name,
        title: site.title ?? null,
        keywords: site.keywords ?? null,
        description: site.description ?? null,
        logo: site.logo ?? null,
        favicon: site.favicon ?? null,
        icp: site.icp ?? null,
        copyright:
          site.copyright ?? (generation?.buildAt ? `© ${generation.buildAt.getFullYear()} ${site.name}` : null),
        theme: site.theme,
        extend: site.extend ?? {},
        settings: site.settings ?? {},
        themeConfig,
      },
      baseUrl,
      nav,
      ads,
      friendLinks: friendLinks.map((l) => ({ name: l.name, url: l.url, logo: l.logo })),
      friendLinkGroups,
      seo,
      searchUrl: `${baseUrl}/search`,
      telemetry: await buildCmsTelemetryContext(site, seo, analyticsContentId, undefined, analyticsChannelId),
      analytics:
        typeof analyticsSiteKey === 'string' && analyticsSiteKey
          ? {
              siteKey: analyticsSiteKey,
              ...(analyticsContentId ? { contentId: analyticsContentId } : {}),
              ...(generation?.generationId ? { deploymentId: generation.generationId } : {}),
              ...(deployment?.releaseId ? { releaseId: deployment.releaseId } : {}),
            }
          : null,
      langAlternates,
      audience: { dynamic: false, member: false },
      assets,
      themeSlots,
    },
    site.id,
  );
}

// ─── 主题样式资产 ─────────────────────────────────────────────────────────────

/**
 * 确保站点主题 CSS 资产已写盘（_assets/theme.{hash}.css），返回当前指纹与内容。
 * 只有冻结构建可以写入代次目录；公开请求和候选预览按需返回资产内容，不改变封存产物。
 */
export async function ensureSiteThemeCssAsset(
  site: CmsSiteRow,
): Promise<{ relPath: string; hash: string; css: string; darkMode: 'auto' | 'light' | 'dark' }> {
  const theme = getBuiltinThemeFallback(site.theme);
  const result = buildSiteThemeCss(theme, site.settings as Record<string, unknown> | null);
  const relPath = `_assets/theme.${result.hash}.css`;
  // Candidate previews are reads too; candidate=true alone does not authorize artifact writes.
  const abs = cmsGenerationContext() && !isCmsFrozenBuild() ? null : resolveStaticFile(site.code, relPath);
  if (abs) {
    try {
      await fs.access(abs);
    } catch {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      // 同 hash 内容恒等，并发写同名文件无害
      await fs.writeFile(abs, result.css, 'utf8');
    }
  }
  return { relPath, hash: result.hash, css: result.css, darkMode: result.darkMode };
}

// ─── 岛脚本资产 ───────────────────────────────────────────────────────────────

/**
 * 确保站点目录下存在当前指纹的岛脚本（_assets/islands.{hash}.js），返回相对路径与内容。
 * 内容全站相同、按内容指纹命名；运行时 miss 可直接返回当前脚本，但不得向封存代次补写文件。
 */
export async function ensureSiteIslandsAsset(site: CmsSiteRow): Promise<IslandsAsset> {
  const asset = await getIslandsAsset();
  const abs = cmsGenerationContext() && !isCmsFrozenBuild() ? null : resolveStaticFile(site.code, asset.relPath);
  if (abs) {
    try {
      await fs.access(abs);
    } catch {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, asset.js, 'utf8');
    }
  }
  return asset;
}

/**
 * 主题样式资产装配：预览路径内联（改主题/参数即时可见、不落盘），
 * 正式渲染确保指纹资产落盘并输出外链。
 * 岛脚本正式与预览均为外链；_assets 路由 miss 时直接返回脚本，冻结构建负责产物落盘。
 */
async function resolveThemeAssets(site: CmsSiteRow, baseUrl: string): Promise<CmsBaseContext['assets']> {
  const isPreview = baseUrl !== '';
  if (isPreview) {
    const theme = getBuiltinThemeFallback(site.theme);
    const result = buildSiteThemeCss(theme, site.settings as Record<string, unknown> | null);
    const islands = await getIslandsAsset();
    return { cssHref: null, inlineCss: result.css, darkMode: result.darkMode, jsHref: `${baseUrl}/${islands.relPath}` };
  }
  const [asset, islands] = await Promise.all([ensureSiteThemeCssAsset(site), ensureSiteIslandsAsset(site)]);
  return {
    cssHref: `${baseUrl}/${asset.relPath}`,
    inlineCss: null,
    darkMode: asset.darkMode,
    jsHref: `${baseUrl}/${islands.relPath}`,
  };
}

/**
 * 多语言站点关联（P5）：站点 settings.language 声明本站语言，
 * settings.langLinks=[{language,siteCode}] 关联其他语言版本站点。
 * 生成 hreflang alternate 列表（含本站）；未配置返回空数组。
 */
async function buildLangAlternates(site: CmsSiteRow): Promise<CmsBaseContext['langAlternates']> {
  const settings = (site.settings ?? {}) as Record<string, unknown>;
  const language = typeof settings.language === 'string' ? settings.language.trim() : '';
  const rawLinks = Array.isArray(settings.langLinks) ? settings.langLinks : [];
  const links = rawLinks
    .map((l) => l as { language?: unknown; siteCode?: unknown })
    .filter(
      (l): l is { language: string; siteCode: string } =>
        typeof l.language === 'string' &&
        l.language.trim() !== '' &&
        typeof l.siteCode === 'string' &&
        l.siteCode.trim() !== '',
    )
    .map((l) => ({ language: l.language.trim(), siteCode: l.siteCode.trim() }));
  if (!language || links.length === 0) return [];

  const linkedSites = await db.query.cmsSites.findMany({
    where: and(
      inArray(
        cmsSites.code,
        links.map((l) => l.siteCode),
      ),
      eq(cmsSites.status, 'enabled'),
    ),
  });
  const siteByCode = new Map(linkedSites.map((s) => [s.code, s]));
  const urlOf = (s: CmsSiteRow) => siteOrigin(s) ?? `/__cms/${s.code}`;

  const alternates: CmsBaseContext['langAlternates'] = [
    { language, name: site.name, url: urlOf(site) || '/', current: true },
  ];
  for (const link of links) {
    const target = siteByCode.get(link.siteCode);
    if (!target || target.id === site.id) continue;
    alternates.push({ language: link.language, name: target.name, url: urlOf(target), current: false });
  }
  return alternates.length > 1 ? alternates : [];
}

/** 列表项映射：只接受列表投影行（无 body），导语走 listSummaryOf（手填摘要 → 生成列 excerpt） */
export function toContentItem(
  row: CmsContentListRow & { coverThumb?: string | null },
  baseUrl: string,
  channel: CmsUrlChannel,
  resolveLink?: CmsLinkResolver,
  listFieldDefs?: Map<number, CmsListModelFieldDefs>,
): CmsContentItem {
  const rawLink = row.externalLink?.trim();
  // 链接型内容：解析后指向目标；目标已删除/下线时降级为不可点（避免指向必然 404 的自身详情页）
  // A resolver miss is a dead/invalid link. Never fall back to the raw value,
  // because old rows may still contain javascript:/protocol-relative payloads.
  const link = rawLink ? (resolveLink?.(rawLink) ?? null) : null;
  const media = (row.mediaData ?? {}) as { images?: unknown[]; mediaType?: 'video' | 'audio' };
  const coverMedia = frozenCmsImageAttributes(row.coverImage, row.media);
  return {
    id: row.id,
    modelId: row.modelId,
    title: row.title,
    titleStyle: row.titleStyle ?? {},
    url: rawLink ? (link?.url ?? '#') : contentUrl(baseUrl, channel, row),
    isExternal: link?.isExternal ?? false,
    contentType: row.contentType,
    summary: listSummaryOf(row, 120),
    coverImage: row.coverImage ?? null,
    coverThumb: row.coverThumb ?? null,
    coverSrcSet: coverMedia.srcSet,
    coverPosition: coverMedia.objectPosition,
    imageCount: Array.isArray(media.images) ? media.images.length : 0,
    mediaType: row.contentType === 'media' ? (media.mediaType ?? 'video') : null,
    author: row.author ?? null,
    source: row.source ?? null,
    publishedAt: formatNullableDateTime(row.publishedAt),
    viewCount: row.viewCount,
    likeCount: row.likeCount,
    favoriteCount: row.favoriteCount,
    isTop: row.isTop,
    isRecommend: row.isRecommend,
    isHot: row.isHot,
    modelFields: listFieldDefs
      ? buildCmsListModelFieldValues(
          row.modelId,
          (row.extend ?? {}) as Record<string, unknown>,
          listFieldDefs,
          row.modelVersionId,
        )
      : [],
  };
}

export function buildPagination(
  baseUrl: string,
  channelPath: string,
  page: number,
  pageSize: number,
  total: number,
): CmsPagination {
  return buildCmsPagination({
    page,
    pageSize,
    total,
    makeUrl: (p) => channelUrl(baseUrl, channelPath, p),
  });
}

export async function buildBreadcrumbs(
  site: CmsSiteRow,
  baseUrl: string,
  channel: CmsChannelRow,
): Promise<CmsBreadcrumb[]> {
  const crumbs: CmsBreadcrumb[] = [{ name: '首页', url: `${baseUrl}/` }];
  const chain: CmsChannelRow[] = [];
  let cursor: CmsChannelRow | null = channel;
  while (cursor) {
    chain.unshift(cursor);
    if (cursor.parentId === 0) break;
    const [parent] = await db
      .select()
      .from(cmsChannels)
      .where(
        and(eq(cmsChannels.id, cursor.parentId), eq(cmsChannels.siteId, site.id), eq(cmsChannels.status, 'enabled')),
      )
      .limit(1);
    cursor = parent ?? null;
  }
  for (const ch of chain) {
    crumbs.push({ name: ch.name, url: channelUrl(baseUrl, ch.path, 1) });
  }
  return crumbs;
}

export function toChannelInfo(channel: CmsChannelRow, baseUrl: string): CmsChannelInfo {
  return {
    id: channel.id,
    name: channel.name,
    url: channelUrl(baseUrl, channel.path, 1),
    description: channel.seoDescription ?? null,
    image: channel.image ?? null,
  };
}
