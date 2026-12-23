import { Hono } from 'hono';
import type { Context } from 'hono';
import { CMS_PREVIEW_PREFIX } from '@zenith/shared/cms';
import { db } from '../../db';
import redis from '../../lib/redis';
import { config } from '../../config';
import logger from '../../lib/logger';
import type { CmsSiteRow } from '../../db/schema';

import type { RenderResult } from '../../services/cms/cms-render.service';

import { cmsDeliverySnapshot, cmsGenerationContext } from '../../services/cms/cms-generation-context';
import {
  CMS_PAGE_CACHE_VERSION,
  cmsDeliveryEpochRequiresDynamic,
  cmsDeliveryEtag,
  cmsDeliveryHeaders,
} from '../../services/cms/cms-delivery-markers';
import { withCmsRenderMemo } from '../../services/cms/cms-build-context';
import {
  readStaticFile,
  writeStaticFile,
  generateSitemapXml,
  buildRobotsTxt,
  isCmsStaticArtifactCurrent,
  assertCmsHybridWriteSafe,
} from '../../services/cms/cms-static.service';

import { withCmsTelemetryEnvironment } from '../../services/cms/cms-telemetry-context';
import { optionalMemberSessionMiddleware } from '../../middleware/optional-member-session';

import { getClientIp } from '../../lib/request-helpers';
import { assertCmsPublishFence, withCmsStaticWriteFence } from '../../services/cms/cms-site-publish-lock.service';
import { lazyService } from '../../lib/lazy-service';

const { renderSitePath, renderSearchPage, renderContentPreviewPage } = lazyService(
  () => import('../../services/cms/cms-render.service'),
);
const { generateRssXml, findChannelByPath, ensureSiteThemeCssAsset, ensureSiteIslandsAsset } = lazyService(
  () => import('../../services/cms/cms-render.service'),
);
const { resolveSiteByHost, resolveSiteByCode } = lazyService(() => import('../../services/cms/cms-sites.service'));
const { resolveRedirect } = lazyService(() => import('../../services/cms/cms-redirects.service'));
const { resolveCmsPreviewRevision } = lazyService(() => import('../../services/cms/cms-preview.service'));
const { cmsGenerationNeedsDynamicDelivery, withCmsPublicGeneration } = lazyService(
  () => import('../../services/cms/cms-generation-storage.service'),
);
const { resolveDynamicCmsPageForPath } = lazyService(() => import('../../services/cms/cms-pages.service'));
const { readCmsCacheEpoch } = lazyService(() => import('../../services/cms/cms-cache.service'));

const PAGE_CACHE_PREFIX = `${config.redis.keyPrefix}cms:page:${CMS_PAGE_CACHE_VERSION}:`;
const SITEMAP_CACHE_PREFIX = `${config.redis.keyPrefix}cms:sitemap:`;
const SITEMAP_CACHE_TTL_SECONDS = 600;

/** dynamic 模式 Redis 页面缓存 TTL：按页面类型分级（详情最长，搜索最短） */
const PAGE_CACHE_TTL_BY_KIND: Record<string, number> = {
  home: 300,
  list: 180,
  page: 300,
  detail: 600,
};
const PAGE_CACHE_TTL_DEFAULT_SECONDS = 60;

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8' } as const;

/**
 * 进程内 single-flight（② Phase 2）：发布使 epoch 变化后同一路径的并发请求会同时回源渲染，
 * 合并为一次渲染可避免发布瞬间的 DB/CPU 踩踏。键含交付快照 epoch（代次+可见性+失效版本），
 * 不同快照不合并；会员/预览/动态页路径不进入合并（结果可能因人而异）。模块级在途表，终态自动清除。
 */
const inflightGenerations = new Map<string, Promise<unknown>>();
function coalesceGeneration<T>(key: string | null, factory: () => Promise<T>): Promise<T> {
  if (!key) return factory();
  const existing = inflightGenerations.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const pending = factory();
  inflightGenerations.set(key, pending);
  const clear = () => {
    if (inflightGenerations.get(key) === pending) inflightGenerations.delete(key);
  };
  pending.then(clear, clear);
  return pending;
}

/** HTML 响应：附带 ETag/Cache-Control，If-None-Match 命中返回 304 */
function htmlResponse(
  c: Context,
  html: string,
  cacheSeconds: number,
  etag: string | null,
  extraHeaders?: Record<string, string>,
) {
  const headers = {
    ...(etag ? { ETag: etag } : {}),
    'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-cache',
    ...extraHeaders,
  };
  if (etag && c.req.header('if-none-match') === etag) {
    return c.newResponse(null, 304, headers);
  }
  return c.newResponse(html, 200, { ...HTML_HEADERS, ...headers });
}

interface ResolvedTarget {
  site: CmsSiteRow;
  /** 站内相对路径（不含预览前缀） */
  sitePath: string;
  /** 渲染链接前缀：正式域名 ''，预览 /__cms/{code} */
  baseUrl: string;
  isPreview: boolean;
}

/** Decode the request path exactly once and reject ambiguous/path-traversal forms. */
function decodeCmsRequestPath(pathname: string): string | null {
  if (/%(?:2f|5c)/i.test(pathname)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (
    decoded.includes('\\') ||
    [...decoded].some((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    })
  )
    return null;
  const segments = decoded.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  return decoded;
}

async function resolveTarget(host: string | undefined, pathname: string): Promise<ResolvedTarget | null> {
  if (pathname.startsWith(`${CMS_PREVIEW_PREFIX}/`)) {
    const rest = pathname.slice(CMS_PREVIEW_PREFIX.length + 1);
    const [code, ...restSegments] = rest.split('/');
    if (!code) return null;
    const site = await resolveSiteByCode(code);
    if (!site) return null;
    return {
      site,
      sitePath: restSegments.join('/'),
      baseUrl: `${CMS_PREVIEW_PREFIX}/${code}`,
      isPreview: true,
    };
  }
  const site = await resolveSiteByHost(host);
  if (!site) return null;
  return { site, sitePath: pathname.replace(/^\/+/, ''), baseUrl: '', isPreview: false };
}

function respond(c: Context, result: RenderResult) {
  if (result.status === 302) return c.redirect(result.location, 302);
  return c.newResponse(result.html, result.status, { ...HTML_HEADERS });
}

/**
 * CMS 前台渲染路由（挂载在所有 /api 路由之后的根路径兜底）：
 * 1. Host / 预览前缀匹配站点；2. 静态文件命中直返；3. miss → SSR 渲染；
 * 4. hybrid 站点渲染后回写静态文件；dynamic 站点走 Redis 页面缓存。
 */
export function createCmsFrontendRoutes(): Hono {
  const app = new Hono();
  app.use('*', optionalMemberSessionMiddleware);

  app.get('*', async (c, next) => {
    const url = new URL(c.req.url);
    const pathname = decodeCmsRequestPath(url.pathname);
    if (pathname == null) return c.text('请求路径无效', 400);
    // 不接管 API / 指标 / 文档等既有路径（挂载在最后，理论上到不了这里，双保险）
    if (pathname.startsWith('/api/') || pathname === '/api' || pathname === '/metrics') {
      return next();
    }

    const target = await resolveTarget(c.req.header('host'), pathname);
    if (!target) return next();
    const { sitePath, baseUrl, isPreview } = target;
    // hybrid 回写意图：deliver 在只读快照事务内渲染、只记录意图，事务结束后在裸连接上执行 fence+写文件（见下方收尾）
    let runHybridWriteback: (() => Promise<void>) | undefined;
    const deliver = async () => {
      const site = (await resolveSiteByCode(target.site.code)) ?? target.site;
      const generation = cmsGenerationContext();
      const delivery = cmsDeliverySnapshot();
      for (const [name, value] of Object.entries(cmsDeliveryHeaders(delivery))) c.header(name, value);
      const runtimeBlocked =
        cmsDeliveryEpochRequiresDynamic(delivery) ||
        (generation ? await cmsGenerationNeedsDynamicDelivery(site.id) : false);
      if (runtimeBlocked) c.header('Cache-Control', 'no-cache');
      const dynamicPage = await resolveDynamicCmsPageForPath(site.id, sitePath);
      const memberViewer = c.get('member');

      // 主题样式资产（内容指纹文件名，长缓存 immutable；miss 时现场生成自愈）
      if (sitePath.startsWith('_assets/') && sitePath.endsWith('.css')) {
        const cached = await readStaticFile(site.code, sitePath);
        if (cached !== null) {
          return c.newResponse(cached, 200, {
            'Content-Type': 'text/css; charset=utf-8',
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
        }
        const asset = await ensureSiteThemeCssAsset(site);
        // 请求的是当前指纹 → immutable；旧指纹（陈旧静态页引用）→ 返回当前内容但禁长缓存，避免污染
        const isCurrent = sitePath === asset.relPath;
        return c.newResponse(asset.css, 200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': isCurrent ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
      }

      // 岛脚本资产（同上规则；内容全站相同，按内容指纹命名）
      if (sitePath.startsWith('_assets/') && sitePath.endsWith('.js')) {
        const cached = await readStaticFile(site.code, sitePath);
        if (cached !== null) {
          return c.newResponse(cached, 200, {
            'Content-Type': 'text/javascript; charset=utf-8',
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
        }
        const asset = await ensureSiteIslandsAsset(site);
        const isCurrent = sitePath === asset.relPath;
        return c.newResponse(asset.js, 200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': isCurrent ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
      }

      // 301/302 重定向规则（优先级最高）
      const redirect = await resolveRedirect(site.id, `/${sitePath}`);
      if (redirect) {
        const location = redirect.toUrl.startsWith('/') ? `${baseUrl}${redirect.toUrl}` : redirect.toUrl;
        return c.redirect(location, redirect.type === 302 ? 302 : 301);
      }

      // IndexNow key 校验文件（{key}.txt，配置于站点 settings.indexNowKey）
      const indexNowKey = (site.settings as Record<string, unknown> | null)?.indexNowKey;
      if (typeof indexNowKey === 'string' && indexNowKey && sitePath === `${indexNowKey}.txt`) {
        return c.text(indexNowKey);
      }

      // 站点 favicon：外链/站内路径直跳，句柄型或未配置时返回内置默认图（避免浏览器 /favicon.ico 404 噪声）
      if (sitePath === 'favicon.ico') {
        const favicon = (site as { favicon?: string | null }).favicon?.trim();
        if (favicon && /^https?:\/\//.test(favicon)) return c.redirect(favicon);
        if (favicon?.startsWith('/')) return c.redirect(`${baseUrl}${favicon}`);
        return c.text(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#2f6fed"/><text x="16" y="22" font-size="16" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif">Z</text></svg>',
          200,
          { 'Content-Type': 'image/svg+xml' },
        );
      }

      // robots.txt / sitemap.xml（始终动态生成，保证实时；sitemap 带 Redis 缓存）
      if (sitePath === 'robots.txt') {
        return c.text(buildRobotsTxt(site));
      }
      const sitemapPart = /^sitemap-([1-9]\d{0,4})\.xml$/.exec(sitePath);
      if (sitePath === 'sitemap.xml' || sitemapPart) {
        const cacheEpoch = await readCmsCacheEpoch(site.id);
        const cacheKey = `${SITEMAP_CACHE_PREFIX}${site.id}:${generation?.generationId ?? 0}:${sitemapPart?.[1] ?? 'index'}:${cacheEpoch}`;
        let xml = runtimeBlocked ? null : await redis.get(cacheKey).catch(() => null);
        if (!xml) {
          xml = await coalesceGeneration(runtimeBlocked ? null : `sitemap:${cacheKey}`, () =>
            generateSitemapXml(site, sitemapPart ? Number(sitemapPart[1]) : undefined),
          );
          if (!runtimeBlocked && (await readCmsCacheEpoch(site.id)) === cacheEpoch) {
            redis.setex(cacheKey, SITEMAP_CACHE_TTL_SECONDS, xml).catch(() => undefined);
          }
        }
        return c.newResponse(xml, 200, { 'Content-Type': 'application/xml; charset=utf-8' });
      }

      // RSS：站点级 /rss.xml 与栏目级 /{channelPath}/rss.xml
      if (sitePath === 'rss.xml' || sitePath.endsWith('/rss.xml')) {
        const channelPath = sitePath === 'rss.xml' ? null : sitePath.slice(0, -'/rss.xml'.length);
        const channel = channelPath ? await findChannelByPath(site.id, channelPath) : null;
        if (channelPath && !channel) return next();
        const cacheEpoch = await readCmsCacheEpoch(site.id);
        const cacheKey = `${SITEMAP_CACHE_PREFIX}rss:${site.id}:${generation?.generationId ?? 0}:${channelPath ?? ''}:${cacheEpoch}`;
        let xml = runtimeBlocked ? null : await redis.get(cacheKey).catch(() => null);
        if (!xml) {
          xml = await coalesceGeneration(runtimeBlocked ? null : `rss:${cacheKey}`, () =>
            generateRssXml(site, channel),
          );
          if (!runtimeBlocked && (await readCmsCacheEpoch(site.id)) === cacheEpoch) {
            redis.setex(cacheKey, SITEMAP_CACHE_TTL_SECONDS, xml).catch(() => undefined);
          }
        }
        return c.newResponse(xml, 200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
      }

      // 草稿预览（签名临时链接，未发布内容可分享给审核人查看；无缓存、不回写静态）
      const previewMatch = /^preview\/(\d+)$/.exec(sitePath.replace(/\/+$/, ''));
      if (previewMatch) {
        const contentId = Number(previewMatch[1]);
        const exp = Number(c.req.query('exp'));
        const sig = c.req.query('sig') ?? '';
        const revision = await resolveCmsPreviewRevision(
          contentId,
          exp,
          sig,
          Number(c.req.query('rid')),
          c.req.query('gid') ?? '',
        );
        if (!revision || revision.siteId !== site.id) {
          return c.text('预览链接无效或已过期', 403);
        }
        const result = await withCmsTelemetryEnvironment('preview', () =>
          renderContentPreviewPage(site, baseUrl, contentId, revision),
        );
        c.header('Cache-Control', 'private, no-store');
        c.header('Referrer-Policy', 'no-referrer');
        return respond(c, result);
      }

      // 搜索页：永远动态渲染（不静态化、不缓存）
      if (sitePath === 'search' || sitePath === 'search/') {
        const keyword = (c.req.query('q') ?? '').trim().slice(0, 64);
        const page = Math.max(1, Number(c.req.query('page')) || 1);
        const result = await renderSearchPage(site, baseUrl, keyword, page, {
          ip: getClientIp(c),
          userAgent: c.req.header('user-agent') ?? null,
          searchId: c.req.query('cmsSearchId'),
        });
        return respond(c, result);
      }

      // 静态文件命中（预览模式跳过，保证后台改动即时可见；非默认通道走 __{code}/ 子树）
      if (
        !runtimeBlocked &&
        !dynamicPage &&
        !isPreview &&
        site.staticMode !== 'dynamic' &&
        (sitePath === '' || sitePath.endsWith('/') || sitePath.endsWith('.html'))
      ) {
        const cached = await readStaticFile(site.code, sitePath);
        const artifactCurrent =
          cached === null
            ? false
            : generation
              ? true
              : await isCmsStaticArtifactCurrent(site.id, site.code, sitePath).catch((error) => {
                  logger.warn(`[CMS] 静态产物状态校验失败，回退 SSR site=${site.code} path=${sitePath}`, error);
                  return false;
                });
        if (cached !== null && artifactCurrent) {
          const etag = cmsDeliveryEtag(cached, delivery);
          if (etag) return htmlResponse(c, cached, PAGE_CACHE_TTL_DEFAULT_SECONDS, etag, { 'X-Cms-Cache': 'static' });
        }
      }

      // dynamic 模式：Redis 页面缓存
      const cacheEpoch = await readCmsCacheEpoch(site.id);
      const cacheKey = `${PAGE_CACHE_PREFIX}${site.id}:${cacheEpoch}:${sitePath}`;
      if (!runtimeBlocked && !dynamicPage && !isPreview && site.staticMode === 'dynamic') {
        const cached = await redis.get(cacheKey).catch(() => null);
        if (cached) {
          const etag = cmsDeliveryEtag(cached, delivery);
          if (etag) return htmlResponse(c, cached, PAGE_CACHE_TTL_DEFAULT_SECONDS, etag, { 'X-Cms-Cache': 'redis' });
        }
      }

      // SSR 渲染（__template = 预览态模板试穿参数：仅预览路径生效；预览本就不回写静态/不写缓存，无污染风险）
      const renderStartedAt = new Date();
      const renderCacheEpoch = cacheEpoch;
      const templateOverride = isPreview ? c.req.query('__template')?.trim() || null : null;
      // 复用 cacheEpoch（代次+可见性+失效版本）作为合并边界：快照不同则响应标记与缓存写回目标也不同，不能共享渲染结果。
      const renderFlightKey =
        !memberViewer && !dynamicPage && !isPreview ? `render:${site.id}:${cacheEpoch}:${sitePath}` : null;
      // 等待者（合并命中在途渲染）不重复登记 hybrid 回写：其 renderStartedAt 晚于真实渲染起点，
      // 用它做 fence 双检会放宽回写窗口；leader 的回写已覆盖同一 HTML。dynamic 缓存写回因 epoch 同键校验仍安全，保留。
      const isFlightWaiter = renderFlightKey !== null && inflightGenerations.has(renderFlightKey);
      const result = await coalesceGeneration(renderFlightKey, () =>
        withCmsRenderMemo(() => renderSitePath(site, baseUrl, sitePath, templateOverride, { member: memberViewer })),
      );
      if (dynamicPage || (result.status === 200 && result.dynamicAudience)) {
        c.header('Cache-Control', 'private, no-store');
        c.header('Vary', 'Authorization, Cookie', { append: true });
        c.header('X-Cms-Cache', 'dynamic-audience');
        return respond(c, result);
      }
      if (result.status === 200) {
        const ttl = PAGE_CACHE_TTL_BY_KIND[result.kind] ?? PAGE_CACHE_TTL_DEFAULT_SECONDS;
        if (!isFlightWaiter && !generation && !dynamicPage && !isPreview && site.staticMode === 'hybrid') {
          // 混合模式：miss 即渲染并回写，下次直接命中静态文件。
          // 回写（fence 双检 + 写文件）必须逃出本快照事务：事务内经 ALS 代理的 db 查 fence 会在提交后抛 UNSAFE_TRANSACTION，故只记录意图、事务结束后再执行。
          runHybridWriteback = () =>
            withCmsStaticWriteFence(
              async () => {
                await assertCmsPublishFence(db, {
                  siteId: site.id,
                  targetType: 'site',
                  expectedThemeRevision: site.themeRevision,
                  expectedTemplateRefsRevision: site.templateRefsRevision,
                  expectedPublicRevision: site.publicRevision,
                });
                await assertCmsHybridWriteSafe(site.id, renderStartedAt);
                if ((await readCmsCacheEpoch(site.id)) !== renderCacheEpoch) {
                  throw new Error('CMS 缓存 epoch 已变化，放弃旧 SSR 回写');
                }
              },
              () => writeStaticFile(site.code, sitePath, result.html),
            );
        }
        if (!runtimeBlocked && !dynamicPage && !isPreview && site.staticMode === 'dynamic') {
          if ((await readCmsCacheEpoch(site.id)) === renderCacheEpoch) {
            redis.setex(cacheKey, ttl, result.html).catch(() => undefined);
          }
        }
        if (!isPreview) {
          return htmlResponse(c, result.html, runtimeBlocked ? 0 : ttl, cmsDeliveryEtag(result.html, delivery));
        }
      }
      return respond(c, result);
    };
    const response = /^preview\/\d+\/?$/.test(sitePath)
      ? await deliver()
      : await withCmsPublicGeneration(target.site.id, deliver);
    // 快照事务已结束：此时执行回写意图，db 不再被 ALS 作用域绑到已提交的只读 tx，fence 读到的是当前版本（过期即放弃回写，语义不变）
    if (runHybridWriteback) {
      void runHybridWriteback().catch((err) => {
        logger.error(`[CMS] 静态回写失败 site=${target.site.code} path=${sitePath}`, err);
      });
    }
    return response;
  });

  return app;
}
