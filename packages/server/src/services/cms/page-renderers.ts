import { resolveCmsCollection } from './cms-content-collections.service';
import { buildCmsTelemetryContext, findCmsRenderedMediaAsset } from './cms-telemetry-render';
import { verifyCmsTelemetryPageToken } from './cms-telemetry-context';
import { cmsGenerationNow } from './cms-generation-context';
import { memoCmsRender } from './cms-build-context';
import {
  frozenCmsImageAttributes,
  frozenCmsMediaForUrl,
  renderCmsFrozenBody,
  cmsDurationLabel,
} from './cms-frozen-media';
import { type ComponentType } from 'react';
import { cmsModelDisplayFor } from '@zenith/shared/cms';
import { eq, and, desc, gt, isNull, inArray, or } from 'drizzle-orm';
import { db } from '../../db';
import { cmsChannels, cmsTags, cmsContentTags, cmsContents } from '../../db/schema';
import type { CmsSiteRow, CmsChannelRow, CmsContentRow } from '../../db/schema';
import { formatIso8601 } from '../../lib/datetime';
import { buildWhere } from '../../lib/where-helpers';
import {
  getBuiltinThemeFallback,
  resolveCustomPageTemplate,
  resolveInteractionTemplate,
  resolveThemeConfig,
} from '../../cms/themes/registry';
import { renderBlocksHtml } from '../../cms/themes/blocks';
import { filterCmsPageBlocksForViewer, hasCmsPageDynamicAudience } from './cms-page-blocks';
import { hasCmsPageVip, type CmsPageMember } from './cms-page-vip';
import type { CmsContentItem, CmsThemeDataApi, CmsThemeContentCollection } from '../../cms/themes/types';
import { isHomeTemplateDefinition } from '../../cms/themes/sdk';
import { buildCmsModelFieldValues, loadCmsListModelFieldDefs } from './cms-model-field-values';
import { channelUrl, tagUrl, contentUrl, customPageUrl, type CmsUrlChannel } from './cms-urls';
import { buildCmsLinkResolver, resolveCmsLink } from './cms-link.service';
import {
  listPublishedContents,
  listHomeContents,
  getPublishedContent,
  getAdjacentContents,
  listContentTags,
  listRelatedContents,
  resolveContentBodyExtend,
  type ResolvedCmsContentListRow,
} from './cms-contents.service';
import { cmsContentListColumns, type CmsContentLinkRow } from './cms-content-columns';
import { resolveCmsContentRow, resolveCmsContentRows, resolveCmsResourcePayload } from './cms-resource-refs.service';
import { searchCmsContents } from './cms-search.service';
import { getEnabledLinkWords, applyLinkWords } from './cms-link-words.service';
import { applyInteractionMarkers } from './cms-interactions.service';
import { isCaptchaEnabled } from './cms-captcha.service';
import { resolveCmsFormCaptcha } from './cms-form-captcha.service';
import { listApprovedComments } from './cms-comments.service';
import { getCmsFormByCode } from './cms-forms.service';
import { resolveCmsWidgetPlacements } from './cms-widgets.service';
import type { CmsFormField, CmsPageBlock, CmsResolvedWidget } from '@zenith/shared/cms';
import { CMS_CONTENT_STATUS_LABELS, isValidCmsAssetUrl, isValidCmsLink } from '@zenith/shared/cms';
import { stripCmsPreviewScripts } from './cms-preview';
import { getEffectivelyEnabledCmsChannelIds } from './cms-channel-visibility.service';
import { sanitizeCmsHtml } from './cms-html-sanitizer';
import type { loadCmsRevision } from './cms-content-revisions.service';
import {
  SEARCH_PAGE_SIZE,
  buildBaseContext,
  buildBreadcrumbs,
  buildPagination,
  mergeSeo,
  renderDoc,
  resolveDetailComponent,
  resolveListComponent,
  siteOrigin,
  splitBodyPages,
  toChannelInfo,
  toContentItem,
  type RenderResult,
} from './render-assets';

// ─── 各页面渲染 ───────────────────────────────────────────────────────────────
/** 渲染可视化搭建页面（含 content-list 区块数据预取） */
export async function renderCustomPage(
  site: CmsSiteRow,
  baseUrl: string,
  pageRow: import('../../db/schema').CmsPageRow,
  opts?: { asHome?: boolean; member?: CmsPageMember },
): Promise<RenderResult> {
  const theme = getBuiltinThemeFallback(site.theme);
  const seo = mergeSeo(site, {
    title:
      pageRow.seoTitle?.trim() || (opts?.asHome ? undefined : `${pageRow.name} - ${site.title?.trim() || site.name}`),
    keywords: pageRow.seoKeywords ?? undefined,
    description: pageRow.seoDescription ?? undefined,
    pathForCanonical: opts?.asHome ? '/' : customPageUrl('', pageRow),
  });
  const pageBlocks = (pageRow.blocks ?? []) as CmsPageBlock[];
  const dynamicAudience = hasCmsPageDynamicAudience(pageRow);
  const member = opts?.member;
  const vip =
    member && pageBlocks.some((block) => block.displayCondition?.audience === 'vip')
      ? await hasCmsPageVip(member)
      : false;
  const base = {
    ...(await buildBaseContext(site, baseUrl, seo)),
    audience: { dynamic: dynamicAudience, member: member !== undefined },
  };
  const resourceResolvedBlocks = await resolveCmsResourcePayload(
    filterCmsPageBlocksForViewer(pageBlocks, { member: member !== undefined, vip }),
    site.id,
  );
  const blocks = await resolveCmsPageBlockUrls(resourceResolvedBlocks, site.id, baseUrl);
  const contentListData = await loadPageContentLists(site.id, baseUrl, blocks);
  const widgetData = await resolveCmsWidgetPlacements(
    site.id,
    baseUrl,
    blocks.flatMap((block) =>
      block.type === 'widget-ref'
        ? [
            {
              key: block.id,
              widgetId: Number(block.props.widgetId),
              rendererKey:
                typeof block.props.rendererKey === 'string'
                  ? (block.props.rendererKey as import('@zenith/shared').CmsWidgetRendererKey)
                  : undefined,
            },
          ]
        : [],
    ),
  );
  const blocksHtml = renderBlocksHtml({ blocks, contentListData, widgetData, themeCode: site.theme });
  const props = {
    ...base,
    page: { name: pageRow.name, slug: pageRow.slug },
    blocksHtml,
  };
  const html = renderDoc(resolveCustomPageTemplate(theme), props);
  return { status: 200, html, kind: opts?.asHome ? 'home' : 'page', pageId: pageRow.id, dynamicAudience };
}

async function loadPageContentLists(
  siteId: number,
  baseUrl: string,
  blocks: CmsPageBlock[],
): Promise<Map<string, CmsContentItem[]>> {
  const lists = blocks.filter((block) => block.type === 'content-list');
  if (!lists.length) return new Map();

  const channelPathMap = await loadChannelPathMap(siteId);
  const hasChannelCode = lists.some((block) => typeof block.props.channelCode === 'string' && block.props.channelCode);
  const channelCodeMap = hasChannelCode ? await loadChannelCodeMap(siteId) : new Map<string, number>();
  const rowsByQuery = new Map<string, ResolvedCmsContentListRow[]>();
  const rowsByBlock = new Map<string, ResolvedCmsContentListRow[]>();
  for (const { id, props } of lists) {
    const code = typeof props.channelCode === 'string' ? props.channelCode : '';
    const channelId = (code ? channelCodeMap.get(code) : Number(props.channelId)) || undefined;
    const tagSlug = typeof props.tagSlug === 'string' ? props.tagSlug.trim() || undefined : undefined;
    const count = Math.min(20, Math.max(1, Number(props.count) || 5));
    const mode = props.mode === 'recommend' || props.mode === 'hot' ? props.mode : 'latest';
    const key = props.collectionId
      ? JSON.stringify(['collection', Number(props.collectionId), count])
      : JSON.stringify(['list', channelId, tagSlug, count, mode]);
    let rows = rowsByQuery.get(key);
    if (!rows) {
      rows = props.collectionId
        ? await resolveCmsCollection(siteId, Number(props.collectionId), { limit: count })
        : await listBlockContents(siteId, { channelId, tagSlug, count, mode });
      rowsByQuery.set(key, rows);
    }
    rowsByBlock.set(id, rows);
  }
  const allRows = [...rowsByQuery.values()].flat();
  const [resolveLink, fieldDefs] = await Promise.all([
    buildCmsLinkResolver(
      siteId,
      baseUrl,
      allRows.map((row) => row.externalLink),
    ),
    loadCmsListModelFieldDefs(allRows),
  ]);
  return new Map(
    [...rowsByBlock].map(([blockId, rows]) => [
      blockId,
      rows.map((row) =>
        toContentItem(row, baseUrl, channelPathMap.get(row.channelId) ?? FALLBACK_URL_CHANNEL, resolveLink, fieldDefs),
      ),
    ]),
  );
}

async function listBlockContents(
  siteId: number,
  opts: { channelId?: number; tagSlug?: string; count: number; mode: 'latest' | 'recommend' | 'hot' },
): Promise<ResolvedCmsContentListRow[]> {
  const effectiveChannelIds = await getEffectivelyEnabledCmsChannelIds(siteId);
  if (effectiveChannelIds.size === 0 || (opts.channelId != null && !effectiveChannelIds.has(opts.channelId))) return [];
  const tagCondition = opts.tagSlug
    ? inArray(
        cmsContents.id,
        db
          .select({ id: cmsContentTags.contentId })
          .from(cmsContentTags)
          .innerJoin(cmsTags, eq(cmsContentTags.tagId, cmsTags.id))
          .where(and(eq(cmsTags.siteId, siteId), eq(cmsTags.slug, opts.tagSlug))),
      )
    : undefined;
  const where = buildWhere(
    eq(cmsContents.siteId, siteId),
    eq(cmsContents.status, 'published'),
    isNull(cmsContents.deletedAt),
    isNull(cmsContents.archivedAt),
    or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow()))!,
    inArray(cmsContents.channelId, [...effectiveChannelIds]),
    tagCondition,
    !opts.tagSlug && opts.channelId ? eq(cmsContents.channelId, opts.channelId) : undefined,
    opts.mode === 'recommend' ? eq(cmsContents.isRecommend, true) : undefined,
    opts.mode === 'hot' ? eq(cmsContents.isHot, true) : undefined,
  );
  const rows = await db
    .select(cmsContentListColumns)
    .from(cmsContents)
    .where(where)
    .orderBy(desc(cmsContents.isTop), desc(cmsContents.publishedAt), desc(cmsContents.id))
    .limit(opts.count);
  return resolveCmsContentRows(rows, siteId);
}

function blockUrlKey(key: string): 'asset' | 'link' | null {
  if (/(?:src|image|poster|logo|icon)$/i.test(key)) return 'asset';
  if (/(?:url|href|link)$/i.test(key)) return 'link';
  return null;
}

async function resolveCmsPageBlockUrls(
  blocks: CmsPageBlock[],
  siteId: number,
  baseUrl: string,
): Promise<CmsPageBlock[]> {
  const rawLinks: string[] = [];
  const walkCollect = (value: unknown, key?: string) => {
    if (typeof value === 'string' && key && blockUrlKey(key)) {
      rawLinks.push(value);
      return;
    }
    if (Array.isArray(value)) value.forEach((item) => walkCollect(item, key));
    else if (value && typeof value === 'object')
      Object.entries(value as Record<string, unknown>).forEach(([childKey, child]) => walkCollect(child, childKey));
  };
  blocks.forEach((block) => walkCollect(block.props));
  const resolver = await buildCmsLinkResolver(siteId, baseUrl, rawLinks);
  const mapValue = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string' && key) {
      const kind = blockUrlKey(key);
      if (kind === 'asset') return isValidCmsAssetUrl(value) ? value : '';
      if (kind === 'link') return isValidCmsLink(value) ? (resolver(value)?.url ?? '') : '';
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => mapValue(item, key));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [
          childKey,
          mapValue(child, childKey),
        ]),
      );
    return value;
  };
  return blocks.map((block) => ({ ...block, props: mapValue(block.props) as Record<string, unknown> }));
}

/** Theme API 数据门面的单次渲染配额：防止 load() 写出取数风暴 */
const THEME_DATA_MAX_CALLS = 20;
const THEME_DATA_MAX_LIMIT = 100;

/**
 * 创建主题模板 load() 可用的只读数据门面（站点隔离；同参数去重复用；限流保护）。
 * 只返回启用栏目下已发布内容，URL 统一经 contentUrl() 生成。
 */
export function createCmsThemeDataApi(site: CmsSiteRow, baseUrl: string): CmsThemeDataApi {
  const memo = new Map<string, Promise<CmsThemeContentCollection>>();
  let calls = 0;
  return {
    contents: {
      list: (query) => {
        const key = JSON.stringify([
          'contents',
          query.collectionId ?? null,
          query.channelId ?? null,
          query.channelCode ?? '',
          query.limit,
          query.recommend ?? false,
          query.hot ?? false,
        ]);
        const cached = memo.get(key);
        if (cached) return cached;
        if (++calls > THEME_DATA_MAX_CALLS) {
          throw new Error(`主题模板单次渲染取数超过 ${THEME_DATA_MAX_CALLS} 次，请合并查询`);
        }
        const promise = (async (): Promise<CmsThemeContentCollection> => {
          const limit = Math.min(THEME_DATA_MAX_LIMIT, Math.max(1, Math.floor(query.limit) || 1));
          let channel: { id: number; code: string; name: string; path: string } | null = null;
          if (query.channelId || query.channelCode) {
            const [row] = await db
              .select({
                id: cmsChannels.id,
                code: cmsChannels.code,
                name: cmsChannels.name,
                path: cmsChannels.path,
              })
              .from(cmsChannels)
              .where(
                and(
                  eq(cmsChannels.siteId, site.id),
                  query.channelId ? eq(cmsChannels.id, query.channelId) : eq(cmsChannels.code, query.channelCode!),
                  eq(cmsChannels.status, 'enabled'),
                ),
              )
              .limit(1);
            // 栏目不存在时返回空集而不是抛错：主题参数配错栏目 code 不应打挂整个首页
            if (!row) return { channel: null, list: [] };
            channel = row;
          }
          const mode = query.recommend ? 'recommend' : query.hot ? 'hot' : 'latest';
          const rows = query.collectionId
            ? await resolveCmsCollection(site.id, query.collectionId, { limit })
            : await listBlockContents(site.id, { channelId: channel?.id, count: limit, mode });
          const channelPathMap = await loadChannelPathMap(site.id);
          const resolveLink = await buildCmsLinkResolver(
            site.id,
            baseUrl,
            rows.map((r) => r.externalLink),
          );
          const listFieldDefs = await loadCmsListModelFieldDefs(rows);
          return {
            channel: channel
              ? { id: channel.id, code: channel.code, name: channel.name, url: channelUrl(baseUrl, channel.path, 1) }
              : null,
            list: rows.map((row) =>
              toContentItem(
                row,
                baseUrl,
                channelPathMap.get(row.channelId) ?? FALLBACK_URL_CHANNEL,
                resolveLink,
                listFieldDefs,
              ),
            ),
          };
        })();
        memo.set(key, promise);
        return promise;
      },
    },
  };
}

interface RenderHomePageOptions {
  homeSidebarOverride?: CmsResolvedWidget | null;
  skipTakeover?: boolean;
}

export async function renderHomePage(
  site: CmsSiteRow,
  baseUrl: string,
  viewer?: { member?: CmsPageMember },
  options?: RenderHomePageOptions,
): Promise<RenderResult> {
  // 可视化页面接管首页（isHome=true 的启用页面优先）
  if (!options?.skipTakeover) {
    const { getHomeTakeoverPage } = await import('./cms-pages.service');
    const takeover = await getHomeTakeoverPage(site.id);
    if (takeover) return renderCustomPage(site, baseUrl, takeover, { asHome: true, member: viewer?.member });
  }
  const theme = getBuiltinThemeFallback(site.theme);
  const seo = mergeSeo(site, { pathForCanonical: '/' });
  const [base, home] = await Promise.all([buildBaseContext(site, baseUrl, seo), listHomeContents(site.id)]);
  const homeSidebar =
    options && Object.hasOwn(options, 'homeSidebarOverride')
      ? (options.homeSidebarOverride ?? null)
      : (base.themeSlots?.['home.sidebar'] ?? null);
  const channelPathMap = await loadChannelPathMap(site.id);
  const resolveLink = await buildCmsLinkResolver(
    site.id,
    baseUrl,
    [...home.latest, ...home.recommended, ...home.hot].map((r) => r.externalLink),
  );
  const homeFieldDefs = await loadCmsListModelFieldDefs([...home.latest, ...home.recommended, ...home.hot]);
  const toItem = (row: ResolvedCmsContentListRow) =>
    toContentItem(row, baseUrl, channelPathMap.get(row.channelId) ?? FALLBACK_URL_CHANNEL, resolveLink, homeFieldDefs);
  const props = {
    ...base,
    latest: home.latest.map(toItem),
    recommended: home.recommended.map(toItem),
    hot: home.hot.map(toItem),
    homeSidebar,
  };
  const indexTemplate = theme.templates.index;
  // 首页模板为 defineHomeTemplate 定义体时：执行 load() 声明式取数并以 data 注入
  if (isHomeTemplateDefinition(indexTemplate)) {
    const cms = createCmsThemeDataApi(site, baseUrl);
    const data = indexTemplate.load ? await indexTemplate.load({ cms, site: base.site, baseUrl }) : {};
    const html = renderDoc(indexTemplate.Component as ComponentType<typeof props & { data: unknown }>, {
      ...props,
      data,
    });
    return { status: 200, html, kind: 'home' };
  }
  const html = renderDoc(indexTemplate, props);
  return { status: 200, html, kind: 'home' };
}

export async function renderCmsWidgetThemePreview(site: CmsSiteRow, widget: CmsResolvedWidget): Promise<string> {
  const result = await renderHomePage(site, `/__cms/${site.code}`, undefined, {
    homeSidebarOverride: widget,
    skipTakeover: true,
  });
  if (result.status !== 200) throw new Error('页面部件主题预览渲染失败');
  return stripCmsPreviewScripts(result.html);
}

export async function loadChannelPathMap(siteId: number): Promise<Map<number, CmsUrlChannel>> {
  return memoCmsRender(`channel-path-map:${siteId}`, async () => {
    const rows = await db
      .select({ id: cmsChannels.id, path: cmsChannels.path, detailPathRule: cmsChannels.detailPathRule })
      .from(cmsChannels)
      .where(eq(cmsChannels.siteId, siteId));
    return new Map(rows.map((r) => [r.id, { path: r.path, detailPathRule: r.detailPathRule }]));
  });
}

/** 栏目在 map 中缺失时的兜底（站点根下不归档），避免生成 `undefined` 路径 */
export const FALLBACK_URL_CHANNEL: CmsUrlChannel = { path: '', detailPathRule: 'none' };

/** 栏目标识 → id（页面搭建区块按 code 引用栏目，站点复制后无需重配） */
async function loadChannelCodeMap(siteId: number): Promise<Map<string, number>> {
  const rows = await db
    .select({ id: cmsChannels.id, code: cmsChannels.code })
    .from(cmsChannels)
    .where(eq(cmsChannels.siteId, siteId));
  return new Map(rows.map((r) => [r.code, r.id]));
}

export async function renderChannelPage(
  site: CmsSiteRow,
  baseUrl: string,
  channel: CmsChannelRow,
  page: number,
  templateOverride?: string | null,
): Promise<RenderResult> {
  const theme = getBuiltinThemeFallback(site.theme);
  if (channel.type === 'link') {
    const resolved = await resolveCmsLink(site.id, baseUrl, channel.linkUrl);
    return { status: 302, location: resolved?.url ?? `${baseUrl}/` };
  }
  const seo = mergeSeo(site, {
    title: channel.seoTitle?.trim() || `${channel.name} - ${site.title?.trim() || site.name}`,
    keywords: channel.seoKeywords ?? undefined,
    description: channel.seoDescription ?? undefined,
    pathForCanonical: channelUrl('', channel.path, page),
  });
  const base = await buildBaseContext(site, baseUrl, seo, undefined, channel.id);
  const breadcrumbs = await buildBreadcrumbs(site, baseUrl, channel);

  if (channel.type === 'page') {
    // 栏目 settings.formCode 绑定自定义表单（联系我们/报名等）
    const formCode =
      typeof (channel.settings as Record<string, unknown> | null)?.formCode === 'string'
        ? String((channel.settings as Record<string, unknown>).formCode)
        : null;
    const form = formCode ? await getCmsFormByCode(site.id, formCode) : null;
    const props = {
      ...base,
      channel: toChannelInfo(channel, baseUrl),
      breadcrumbs,
      contentHtml: await resolveCmsResourcePayload(channel.pageContent ?? '', site.id),
      form: form
        ? {
            id: form.id,
            code: form.code,
            name: form.name,
            action: `/api/public/cms/forms/${site.code}/${form.code}`,
            returnUrl: channelUrl(baseUrl, channel.path, 1),
            successMessage: form.successMessage ?? null,
            fields: (form.fields ?? []) as CmsFormField[],
            captcha: resolveCmsFormCaptcha(form, site),
          }
        : null,
    };
    const html = renderDoc(theme.templates.page, props);
    return { status: 200, html, kind: 'page' };
  }

  const { total, rows } = await listPublishedContents(site.id, channel.id, page, channel.pageSize);
  if (page > 1 && rows.length === 0) return renderNotFound(site, baseUrl, `/${channel.path}/index_${page}.html`);
  const resolvedList = resolveListComponent(site, channel, templateOverride);
  const resolveLink = await buildCmsLinkResolver(
    site.id,
    baseUrl,
    rows.map((r) => r.externalLink),
  );
  // 详情 URL 必须按内容自己的主栏目算：列表会聚合副栏目内容（listPublishedContents 含
  // cms_content_channels），而详情页只在主栏目路径下可达（getPublishedContent 锁 channelId）。
  // 用当前栏目拼链接会让副栏目条目全部指向 404，也会给同一内容制造第二个 URL。
  const channelPathMap = await loadChannelPathMap(site.id);
  const listFieldDefs = await loadCmsListModelFieldDefs(rows);
  const props = {
    ...base,
    channel: toChannelInfo(channel, baseUrl),
    breadcrumbs,
    items: rows.map((r) =>
      toContentItem(r, baseUrl, channelPathMap.get(r.channelId) ?? FALLBACK_URL_CHANNEL, resolveLink, listFieldDefs),
    ),
    pagination: buildPagination(baseUrl, channel.path, page, channel.pageSize, total),
  };
  const html = renderDoc(resolvedList.component, props);
  return { status: 200, html, kind: 'list', channelId: channel.id };
}

/** 详情页专属上下文片段：形态数据 + 正文分页 */
function buildDetailExtras(
  row: CmsContentRow,
  resolvedBody: string | null,
  baseUrl: string,
  channel: CmsUrlChannel,
  bodyPage: number,
) {
  const media = (row.mediaData ?? {}) as {
    images?: { url?: string; thumb?: string | null; caption?: string | null }[];
    mediaUrl?: string;
    poster?: string;
    duration?: string;
  };
  const albumImages = (Array.isArray(media.images) ? media.images : [])
    .filter((img) => typeof img?.url === 'string' && !!img.url && isValidCmsAssetUrl(img.url))
    .map((img) => ({
      url: img.url!,
      thumb: typeof img.thumb === 'string' && isValidCmsAssetUrl(img.thumb) ? img.thumb : null,
      caption: img.caption ?? null,
      ...frozenCmsImageAttributes(img.url, row.media),
    }));

  const bodyPages = splitBodyPages(renderCmsFrozenBody(resolvedBody ?? '', row.media));
  const frozenMedia = frozenCmsMediaForUrl(media.mediaUrl, row.media);
  const totalPages = bodyPages.length;
  const pageBody = bodyPages[Math.min(bodyPage, totalPages) - 1] ?? '';
  const bodyPagination =
    totalPages > 1
      ? {
          page: bodyPage,
          totalPages,
          pages: bodyPages.map((_, i) => ({
            page: i + 1,
            url: contentUrl(baseUrl, channel, row, i + 1),
            current: i + 1 === bodyPage,
          })),
          prevUrl: bodyPage > 1 ? contentUrl(baseUrl, channel, row, bodyPage - 1) : null,
          nextUrl: bodyPage < totalPages ? contentUrl(baseUrl, channel, row, bodyPage + 1) : null,
        }
      : null;

  return {
    pageBody,
    totalPages,
    extras: {
      bodyPagination,
      attachments: (Array.isArray(row.attachments) ? row.attachments : []).filter((attachment) => {
        if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) return false;
        const url = (attachment as unknown as Record<string, unknown>).url;
        return typeof url === 'string' && isValidCmsAssetUrl(url);
      }),
      albumImages,
      mediaUrl: typeof media.mediaUrl === 'string' && isValidCmsAssetUrl(media.mediaUrl) ? media.mediaUrl : null,
      mediaPoster:
        typeof media.poster === 'string' && isValidCmsAssetUrl(media.poster)
          ? media.poster
          : (frozenMedia?.poster?.url ?? null),
      mediaDuration: media.duration || cmsDurationLabel(frozenMedia?.duration),
      mediaResourceId: frozenMedia
        ? Number(Object.entries(row.media ?? {}).find(([, value]) => value === frozenMedia)?.[0]) || undefined
        : undefined,
      mediaAssetVersionId: frozenMedia?.assetVersionId,
      mediaSubtitle:
        frozenMedia?.subtitle && isValidCmsAssetUrl(frozenMedia.subtitle.url) ? frozenMedia.subtitle : null,
    },
  };
}
export async function renderDetailPage(
  site: CmsSiteRow,
  baseUrl: string,
  channel: CmsChannelRow,
  idOrSlug: string,
  bodyPage = 1,
  templateOverride?: string | null,
  canonicalGuardPath?: string | null,
): Promise<RenderResult> {
  const row = await getPublishedContent(site.id, channel.id, idOrSlug);
  if (!row) return renderNotFound(site, baseUrl, `/${channel.path}/${idOrSlug}.html`);
  if (row.externalLink?.trim()) {
    const resolved = await resolveCmsLink(site.id, baseUrl, row.externalLink);
    // 站内目标已删除/下线 → 该链接内容不再有可达目标，按 404 处理
    if (!resolved) return renderNotFound(site, baseUrl, `/${channel.path}/${idOrSlug}.html`);
    return { status: 302, location: resolved.url };
  }

  const canonicalPath = contentUrl('', channel, row, bodyPage);
  // 归档目录/自定义静态路径下，同一内容只允许在规范路径上可达，
  // 否则剥离归档段后的宽松匹配会让内容在任意目录名下重复可访问（SEO 重复内容 + 静态产物错位）
  if (canonicalGuardPath != null && `/${canonicalGuardPath.replace(/^\/+/, '')}` !== canonicalPath) {
    return renderNotFound(site, baseUrl, `/${canonicalGuardPath.replace(/^\/+/, '')}`);
  }
  const origin = siteOrigin(site);
  const seo = mergeSeo(site, {
    title:
      (row.seoTitle?.trim() || `${row.title} - ${site.title?.trim() || site.name}`) +
      (bodyPage > 1 ? `（第${bodyPage}页）` : ''),
    keywords: row.seoKeywords ?? undefined,
    description: row.seoDescription ?? row.summary ?? undefined,
    ogTitle: row.title,
    ogImage: row.coverImage ?? undefined,
    ogImageAlt: row.socialImageAlt ?? undefined,
    ogType: 'article',
    articlePublishedTime: formatIso8601(row.publishedAt),
    articleModifiedTime: formatIso8601(row.updatedAt),
    articleAuthor: row.author ?? null,
    twitterCreator: row.twitterCreator ?? null,
    pathForCanonical: canonicalPath,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: row.title,
      description: row.seoDescription ?? row.summary ?? undefined,
      image: row.coverImage ?? undefined,
      author: row.author ? { '@type': 'Person', name: row.author } : undefined,
      datePublished: formatIso8601(row.publishedAt) ?? undefined,
      mainEntityOfPage: origin ? `${origin}${canonicalPath}` : undefined,
    },
  });
  const [base, breadcrumbs, adjacent, tags, linkWords, comments, relatedRows, resolved, modelFields] =
    await Promise.all([
      buildBaseContext(site, baseUrl, seo, row.id),
      buildBreadcrumbs(site, baseUrl, channel),
      getAdjacentContents(row),
      listContentTags(row.id),
      getEnabledLinkWords(site.id),
      listApprovedComments(row.id),
      listRelatedContents(row),
      resolveContentBodyExtend(row, site.id),
      buildCmsModelFieldValues(
        row.modelId,
        (row.extend ?? {}) as Record<string, unknown>,
        row.modelVersionId,
        Object.values(cmsModelDisplayFor(resolveThemeConfig(site.theme, site.settings), row.modelId)?.fields ?? {}),
      ),
    ]);
  const resolveLink = await buildCmsLinkResolver(site.id, baseUrl, [
    row.externalLink,
    ...linkWords.map((word) => word.url),
  ]);
  const safeBody = sanitizeCmsHtml(resolved.body);
  const related = await buildRelatedLinks(baseUrl, relatedRows);
  const { pageBody, totalPages, extras } = buildDetailExtras(row, safeBody, baseUrl, channel, bodyPage);
  if (base.telemetry && extras.mediaUrl && !extras.mediaResourceId) {
    const page = verifyCmsTelemetryPageToken(base.telemetry.contextToken);
    const asset = await findCmsRenderedMediaAsset(site.id, extras.mediaUrl, page?.revisionId);
    if (asset) {
      extras.mediaResourceId = asset.resourceId;
      extras.mediaAssetVersionId = asset.assetVersionId;
    }
  }
  if (bodyPage > totalPages) return renderNotFound(site, baseUrl, `/${channel.path}/${idOrSlug}_${bodyPage}.html`);
  const detailTemplate = await resolveDetailComponent(site, channel, row.detailTemplate, row.modelId, templateOverride);
  const props = {
    ...base,
    channel: toChannelInfo(channel, baseUrl),
    breadcrumbs,
    content: {
      ...toContentItem(row, baseUrl, channel, resolveLink),
      body: applyInteractionMarkers(applyLinkWords(pageBody, linkWords, resolveLink), site.code, row.siteId),
      ...extras,
      extend: resolved.extend,
      modelFields: await resolveCmsResourcePayload(modelFields, site.id),
      tags: tags.map((t) => ({ name: t.name, slug: t.slug, url: tagUrl(baseUrl, t.slug, 1) })),
      prev: adjacent.prev ? { title: adjacent.prev.title, url: contentUrl(baseUrl, channel, adjacent.prev) } : null,
      next: adjacent.next ? { title: adjacent.next.title, url: contentUrl(baseUrl, channel, adjacent.next) } : null,
    },
    related,
    comments: comments.map((cm) => ({
      id: cm.id,
      parentId: cm.parentId,
      nickname: cm.nickname,
      content: cm.content,
      likeCount: cm.likeCount,
      isMember: cm.memberId != null,
      createdAt: cm.createdAt,
    })),
    commentForm: {
      action: '/api/public/cms/comments',
      contentId: row.id,
      returnUrl: contentUrl(baseUrl, channel, row),
      memberSubmitApi: `/api/member/cms/contents/${row.id}/comments`,
      captchaEnabled: isCaptchaEnabled(site),
    },
  };
  const html = renderDoc(detailTemplate.component, props);
  return { status: 200, html, kind: 'detail', contentId: row.id };
}

/** 相关文章行 → 前台链接（跨栏目取各自栏目路径） */
async function buildRelatedLinks(
  baseUrl: string,
  rows: CmsContentLinkRow[],
): Promise<{ title: string; url: string }[]> {
  if (rows.length === 0) return [];
  const channelIds = [...new Set(rows.map((r) => r.channelId))];
  const channels = await db
    .select({ id: cmsChannels.id, path: cmsChannels.path, detailPathRule: cmsChannels.detailPathRule })
    .from(cmsChannels)
    .where(inArray(cmsChannels.id, channelIds));
  const pathById = new Map(channels.map((ch) => [ch.id, { path: ch.path, detailPathRule: ch.detailPathRule }]));
  return rows
    .filter((r) => pathById.has(r.channelId))
    .map((r) => ({ title: r.title, url: contentUrl(baseUrl, pathById.get(r.channelId)!, r) }));
}

/**
 * 草稿预览渲染（签名链接访问，不校验发布状态）：
 * 复用详情页模板，顶部注入预览提示条；无缓存、无静态回写、无浏览计数。
 */
export async function renderContentPreviewPage(
  site: CmsSiteRow,
  baseUrl: string,
  contentId: number,
  revision?: Awaited<ReturnType<typeof loadCmsRevision>>,
): Promise<RenderResult> {
  const raw = revision?.contentId === contentId && revision.siteId === site.id ? revision.payload : null;
  if (!raw) return renderNotFound(site, baseUrl, `/preview/${contentId}`);
  // 草稿预览同样要把素材句柄还原为真实地址，否则预览页出现 cms-res:// 裸串
  const row = await resolveCmsContentRow(raw, site.id);
  const [channel] = await db.select().from(cmsChannels).where(eq(cmsChannels.id, row.channelId)).limit(1);
  if (!channel) return renderNotFound(site, baseUrl, `/preview/${contentId}`);

  const seo = mergeSeo(site, {
    title: `【预览】${row.title}`,
    description: row.seoDescription ?? row.summary ?? undefined,
    pathForCanonical: contentUrl('', channel, row),
    ogTitle: row.title,
    ogImage: row.coverImage ?? undefined,
    ogImageAlt: row.socialImageAlt ?? undefined,
    ogType: 'article',
    articlePublishedTime: formatIso8601(row.publishedAt),
    articleModifiedTime: formatIso8601(row.updatedAt),
    articleAuthor: row.author ?? null,
    twitterCreator: row.twitterCreator ?? null,
  });
  const [base, breadcrumbs, tags, linkWords, resolved, previewModelFields] = await Promise.all([
    buildBaseContext(site, baseUrl, seo),
    buildBreadcrumbs(site, baseUrl, channel),
    revision?.snapshot.tagIds.length
      ? db.select().from(cmsTags).where(inArray(cmsTags.id, revision.snapshot.tagIds))
      : Promise.resolve([]),
    getEnabledLinkWords(site.id),
    resolveContentBodyExtend(row, site.id),
    buildCmsModelFieldValues(
      row.modelId,
      (row.extend ?? {}) as Record<string, unknown>,
      row.modelVersionId,
      Object.values(cmsModelDisplayFor(resolveThemeConfig(site.theme, site.settings), row.modelId)?.fields ?? {}),
    ),
  ]);
  const previewTemplate = await resolveDetailComponent(site, channel, row.detailTemplate, row.modelId);
  const { pageBody: previewBody, extras: previewExtras } = buildDetailExtras(
    row,
    sanitizeCmsHtml(resolved.body),
    baseUrl,
    channel,
    1,
  );
  const resolveLink = await buildCmsLinkResolver(site.id, baseUrl, [
    row.externalLink,
    ...linkWords.map((word) => word.url),
  ]);
  const props = {
    ...base,
    channel: toChannelInfo(channel, baseUrl),
    breadcrumbs,
    content: {
      ...toContentItem(row, baseUrl, channel, resolveLink),
      body: applyInteractionMarkers(applyLinkWords(previewBody, linkWords, resolveLink), site.code, row.siteId),
      ...previewExtras,
      extend: resolved.extend,
      modelFields: await resolveCmsResourcePayload(previewModelFields, site.id),
      tags: tags.map((t) => ({ name: t.name, slug: t.slug, url: tagUrl(baseUrl, t.slug, 1) })),
      prev: null,
      next: null,
    },
    related: [],
    comments: [],
    commentForm: {
      action: '/api/public/cms/comments',
      contentId: row.id,
      returnUrl: contentUrl(baseUrl, channel, row),
      memberSubmitApi: `/api/member/cms/contents/${row.id}/comments`,
      captchaEnabled: isCaptchaEnabled(site),
    },
  };
  const html = renderDoc(previewTemplate.component, props);
  const statusLabel = CMS_CONTENT_STATUS_LABELS[row.status] ?? row.status;
  const banner =
    '<div style="position:sticky;top:0;z-index:9999;background:#fff7e6;border-bottom:1px solid #ffd591;' +
    'color:#874d00;padding:8px 16px;font-size:13px;text-align:center">' +
    `草稿预览 — 当前状态：${statusLabel}；本页面由带签名的临时链接生成，与最终发布效果可能存在差异</div>`;
  return { status: 200, html: html.replace(/(<body[^>]*>)/i, `$1${banner}`), kind: 'detail', contentId: row.id };
}

export async function renderSearchPage(
  site: CmsSiteRow,
  baseUrl: string,
  keyword: string,
  page: number,
  track?: { ip: string | null; userAgent: string | null; searchId?: string },
): Promise<RenderResult> {
  const theme = getBuiltinThemeFallback(site.theme);
  const seo = mergeSeo(site, {
    title: keyword ? `搜索：${keyword} - ${site.name}` : `搜索 - ${site.name}`,
    pathForCanonical: '/search',
  });
  const base = await buildBaseContext(site, baseUrl, seo);
  const result = keyword
    ? await searchCmsContents({
        siteId: site.id,
        keyword,
        page,
        pageSize: SEARCH_PAGE_SIZE,
        skipAccessCheck: true,
        trackKeyword: Boolean(track),
      })
    : { list: [], total: 0, page, pageSize: SEARCH_PAGE_SIZE, tokens: [] };
  base.telemetry = await buildCmsTelemetryContext(site, seo, undefined, {
    keyword,
    resultCount: result.total,
    page,
    ...(track?.searchId && /^[0-9a-f-]{36}$/i.test(track.searchId) ? { searchId: track.searchId } : {}),
  });
  const searchPageUrl = (p: number) => `${baseUrl}/search?q=${encodeURIComponent(keyword)}&page=${p}`;
  const totalPages = Math.max(1, Math.ceil(result.total / SEARCH_PAGE_SIZE));
  const pages = [];
  const start = Math.max(1, page - 2);
  for (let p = start; p <= Math.min(totalPages, start + 4); p++) {
    pages.push({ page: p, url: searchPageUrl(p), current: p === page });
  }
  const props = {
    ...base,
    keyword,
    results: result.list,
    pagination: {
      page,
      pageSize: SEARCH_PAGE_SIZE,
      total: result.total,
      totalPages,
      prevUrl: page > 1 ? searchPageUrl(page - 1) : null,
      nextUrl: page < totalPages ? searchPageUrl(page + 1) : null,
      pages,
    },
  };
  const html = renderDoc(theme.templates.search, props);
  return { status: 200, html, kind: 'search' };
}

export async function renderNotFound(site: CmsSiteRow, baseUrl: string, path: string): Promise<RenderResult> {
  const theme = getBuiltinThemeFallback(site.theme);
  const seo = mergeSeo(site, { title: `页面不存在 - ${site.name}` });
  const base = await buildBaseContext(site, baseUrl, seo);
  const props = { ...base, telemetry: null, path };
  const html = renderDoc(theme.templates.notFound, props);
  return { status: 404, html, kind: 'notFound' };
}

// ─── 前台统一互动问卷页（题目公开；提交与结果状态走 API）─────────────────────────
export async function renderInteractionPage(site: CmsSiteRow, baseUrl: string, code: string): Promise<RenderResult> {
  const { getPublicCmsInteractionByCode } = await import('./cms-interactions.service');
  const interaction = await getPublicCmsInteractionByCode(site.id, code);
  if (!interaction) return renderNotFound(site, baseUrl, `/interaction/${code}/`);
  const seo = mergeSeo(site, {
    title: `${interaction.title} - ${site.title?.trim() || site.name}`,
    description: interaction.description ?? undefined,
    pathForCanonical: `/interaction/${code}/`,
  });
  const base = await buildBaseContext(site, baseUrl, seo);
  const props = {
    ...base,
    breadcrumbs: [
      { name: '首页', url: `${baseUrl}/` },
      { name: interaction.title, url: `${baseUrl}/interaction/${code}/` },
    ],
    interaction: {
      id: interaction.id,
      code: interaction.code,
      kind: interaction.kind,
      title: interaction.title,
      description: interaction.description ?? null,
      participantScope: interaction.participantScope,
      repeatPolicy: interaction.repeatPolicy,
      resultVisibility: interaction.resultVisibility,
      captchaPolicy: interaction.captchaPolicy,
      questions: [...interaction.questions]
        .sort((a, b) => a.sort - b.sort || a.id - b.id)
        .map((question) => ({
          id: question.id,
          label: question.label,
          type: question.type,
          required: question.required,
          options: question.options ?? [],
          minChoices: question.minChoices,
          maxChoices: question.maxChoices,
          allowOther: question.allowOther,
          otherLabel: question.otherLabel ?? null,
          ratingMax: question.ratingMax,
          matrixRows: question.matrixRows ?? [],
          pageNo: question.pageNo,
          visibleWhen: question.visibleWhen ?? null,
        })),
    },
    submit: {
      stateApi: `/api/public/cms/interactions/${site.code}/${interaction.code}`,
      publicSubmitApi: `/api/public/cms/interactions/${site.code}/${interaction.code}/submit`,
      memberSubmitApi: `/api/member/cms/interactions/${interaction.id}/submit?siteId=${site.id}`,
    },
  };
  const html = renderDoc(resolveInteractionTemplate(getBuiltinThemeFallback(site.theme)), props);
  return { status: 200, html, kind: 'page' };
}
