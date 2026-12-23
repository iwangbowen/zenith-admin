import { cmsGenerationNow } from './cms-generation-context';
import { sql, and, eq, gt, inArray, isNull, or, type SQL } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import { db } from '../../db';
import { cmsContents, cmsChannels, cmsModelVersions } from '../../db/schema';
import { formatNullableDateTime } from '../../lib/datetime';
import { keywordCondition, buildWhere, withPagination } from '../../lib/where-helpers';
import { config } from '../../config';
import redis from '../../lib/redis';
import { cmsSearchContract } from '@zenith/shared/cms';
import type { CmsChannelDetailPathRule, CmsSearchResult } from '@zenith/shared/cms';
import { assertSiteAccess, ensureCmsSiteExists } from './cms-sites.service';
import { contentUrl } from './cms-urls';
import { buildCmsLinkResolver } from './cms-link.service';
import type { CmsLinkResolver } from './cms-link.service';
import { getEffectivelyEnabledCmsChannelIds } from './cms-channel-visibility.service';
import { assertAllCmsSiteChannelsAccess, getAccessibleChannelIds } from './cms-channels.service';
import { listSummaryOf } from './cms-content-columns';
import { cmsGenerationContext } from './cms-generation-context';
import {
  TSVECTOR_CONFIG,
  buildCmsTokenQuery,
  buildSearchVector,
  buildSnippet,
  ensureCmsSearchDictionary,
  extendSearchTexts,
  highlightTokens,
  segmentForQuery,
  stripHtml,
  usesAppSegmentation,
} from './cms-search-vector';

export {
  buildCmsSearchCondition,
  buildSnippet,
  contentSearchVector,
  contentSearchVectorOnUpdate,
  ensureCmsSearchDictionary,
  extendSearchTexts,
  filterCmsSearchTokens,
  highlightTokens,
  reloadCmsSearchDict,
  releaseCmsGenerationSearchDictionary,
  segmentForIndex,
  segmentForQuery,
  stripHtml,
  usesAppSegmentation,
} from './cms-search-vector';
export type { ContentSearchSource, SearchVectorInput } from './cms-search-vector';

// ─── 搜索热词（Redis ZSET，前台每次检索计数）───────────────────────────────────
const HOTWORD_PREFIX = `${config.redis.keyPrefix}cms:hotwords:`;

export function recordSearchKeyword(siteId: number, keyword: string): void {
  if (cmsGenerationContext()?.candidate) return;
  const kw = keyword.trim().slice(0, 32);
  if (!kw) return;
  redis.zincrby(`${HOTWORD_PREFIX}${siteId}`, 1, kw).catch(() => undefined);
}

export async function getHotKeywords(siteId: number, limit = 20): Promise<{ keyword: string; count: number }[]> {
  await assertSiteAccess(siteId);
  await assertAllCmsSiteChannelsAccess(siteId);
  const raw = await redis
    .zrevrange(`${HOTWORD_PREFIX}${siteId}`, 0, limit - 1, 'WITHSCORES')
    .catch(() => [] as string[]);
  const out: { keyword: string; count: number }[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    out.push({ keyword: raw[i], count: Number(raw[i + 1]) || 0 });
  }
  return out;
}

export async function clearHotKeywords(siteId: number): Promise<void> {
  await assertSiteAccess(siteId);
  await assertAllCmsSiteChannelsAccess(siteId);
  await redis.del(`${HOTWORD_PREFIX}${siteId}`).catch(() => undefined);
}

export type CmsSearchQuery = QueryOutputOf<typeof cmsSearchContract.test> & {
  skipAccessCheck?: boolean;
  trackKeyword?: boolean;
};

interface SearchRowShape {
  id: number;
  siteId: number;
  channelId: number;
  channelName: string | null;
  channelPath: string | null;
  channelDetailPathRule: CmsChannelDetailPathRule | null;
  title: string;
  slug: string | null;
  staticPath: string | null;
  contentType: string;
  externalLink: string | null;
  summary: string | null;
  excerpt: string | null;
  publishedAt: Date | null;
  createdAt: Date | null;
  rank: number;
}

function mapSearchRow(row: SearchRowShape, tokens: string[], resolveLink?: CmsLinkResolver): CmsSearchResult {
  // 导语来源与列表一致：手填摘要，否则数据库生成列 excerpt（正文纯文本前 400 字），结果页不再解压正文
  const plainSummary = stripHtml(listSummaryOf(row, 400) ?? '');
  // 外链形态：搜索结果直接指向外部地址；站内形态必须与静态化/模板共用 contentUrl()，
  // 否则归档目录（detailPathRule）与自定义 staticPath 的内容会得到指向 404 的手拼链接
  const resolvedLink = row.externalLink ? resolveLink?.(row.externalLink) : null;
  const isExternal = resolvedLink?.isExternal === true;
  const url =
    resolvedLink?.url ??
    (row.externalLink
      ? '#'
      : contentUrl(
          '',
          { path: row.channelPath ?? '', detailPathRule: row.channelDetailPathRule ?? 'none' },
          {
            id: row.id,
            slug: row.slug,
            staticPath: row.staticPath,
            publishedAt: row.publishedAt,
            createdAt: row.createdAt,
          },
        ));
  return {
    id: row.id,
    siteId: row.siteId,
    channelId: row.channelId,
    channelName: row.channelName,
    title: row.title,
    titleHighlight: highlightTokens(row.title, tokens),
    snippet: buildSnippet(plainSummary, tokens),
    url,
    isExternal,
    publishedAt: formatNullableDateTime(row.publishedAt),
    rank: Number(row.rank) || 0,
  };
}

/** 站内全文检索：精确 AND 命中 → 前缀 OR 近似召回 → 标题 ILIKE 兜底，三级召回逐级放宽 */
export async function searchCmsContents(
  q: CmsSearchQuery,
): Promise<{ list: CmsSearchResult[]; total: number; page: number; pageSize: number; tokens: string[] }> {
  const { siteId, keyword, page, pageSize } = q;
  if (!q.skipAccessCheck) {
    await ensureCmsSiteExists(siteId);
    await assertSiteAccess(siteId);
  }
  const accessibleChannelIds = q.skipAccessCheck ? null : await getAccessibleChannelIds();
  await ensureCmsSearchDictionary(siteId);
  const tokens = segmentForQuery(keyword, siteId);
  const empty = { list: [] as CmsSearchResult[], total: 0, page, pageSize, tokens };
  if (tokens.length === 0) return empty;
  if (q.trackKeyword !== false) recordSearchKeyword(siteId, keyword);

  const cfg = sql.raw(`'${TSVECTOR_CONFIG}'`);
  const tsquery = usesAppSegmentation()
    ? buildCmsTokenQuery(tokens, siteId)
    : sql`plainto_tsquery(${cfg}::regconfig, ${keyword.trim()})`;
  const effectivelyEnabledChannelIds = await getEffectivelyEnabledCmsChannelIds(siteId);
  if (effectivelyEnabledChannelIds.size === 0) return empty;
  const baseWhere = buildWhere(
    eq(cmsContents.siteId, siteId),
    eq(cmsContents.status, 'published'),
    isNull(cmsContents.deletedAt),
    isNull(cmsContents.archivedAt),
    or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
    eq(cmsChannels.status, 'enabled'),
    eq(cmsChannels.siteId, siteId),
    inArray(cmsChannels.id, [...effectivelyEnabledChannelIds]),
    accessibleChannelIds !== null ? inArray(cmsContents.channelId, accessibleChannelIds) : undefined,
  );

  const selectShape = {
    id: cmsContents.id,
    siteId: cmsContents.siteId,
    channelId: cmsContents.channelId,
    channelName: cmsChannels.name,
    channelPath: cmsChannels.path,
    channelDetailPathRule: cmsChannels.detailPathRule,
    title: cmsContents.title,
    slug: cmsContents.slug,
    staticPath: cmsContents.staticPath,
    contentType: cmsContents.contentType,
    externalLink: cmsContents.externalLink,
    summary: cmsContents.summary,
    excerpt: cmsContents.excerpt,
    publishedAt: cmsContents.publishedAt,
    createdAt: cmsContents.createdAt,
  };
  const countMatching = async (where: SQL | undefined): Promise<number> => {
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(cmsContents)
      .innerJoin(cmsChannels, eq(cmsContents.channelId, cmsChannels.id))
      .where(where);
    return result?.count ?? 0;
  };

  const ftsWhere = and(baseWhere, sql`${cmsContents.searchVector} @@ ${tsquery}`);
  const [total, rows] = await Promise.all([
    countMatching(ftsWhere),
    withPagination(
      db
        .select({ ...selectShape, rank: sql<number>`ts_rank_cd(${cmsContents.searchVector}, ${tsquery})`.as('rank') })
        .from(cmsContents)
        .leftJoin(cmsChannels, eq(cmsContents.channelId, cmsChannels.id))
        .where(ftsWhere)
        .orderBy(sql`rank desc`, sql`${cmsContents.publishedAt} desc nulls last`)
        .$dynamic(),
      page,
      pageSize,
    ),
  ]);

  if (total > 0) {
    const resolveLink = await buildCmsLinkResolver(
      siteId,
      '',
      rows.map((r) => r.externalLink),
    );
    return { list: rows.map((r) => mapSearchRow(r, tokens, resolveLink)), total, page, pageSize, tokens };
  }

  // 回退一（仅应用层分词配置）：截断词/两侧切词不齐时 AND 全命中会整体落空，
  // 改用「前缀 + OR」近似召回（遗 → 遗失:*），ts_rank_cd 保证命中越多越靠前
  if (usesAppSegmentation()) {
    const prefixTokens = tokens.filter((t) => /^[\p{L}\p{N}]+$/u.test(t)).slice(0, 10);
    if (prefixTokens.length > 0) {
      const orTsquery = sql`to_tsquery(${cfg}::regconfig, ${prefixTokens.map((t) => `${t}:*`).join(' | ')})`;
      const orWhere = and(baseWhere, sql`${cmsContents.searchVector} @@ ${orTsquery}`);
      const [orTotal, orRows] = await Promise.all([
        countMatching(orWhere),
        withPagination(
          db
            .select({
              ...selectShape,
              rank: sql<number>`ts_rank_cd(${cmsContents.searchVector}, ${orTsquery})`.as('rank'),
            })
            .from(cmsContents)
            .leftJoin(cmsChannels, eq(cmsContents.channelId, cmsChannels.id))
            .where(orWhere)
            .orderBy(sql`rank desc`, sql`${cmsContents.publishedAt} desc nulls last`)
            .$dynamic(),
          page,
          pageSize,
        ),
      ]);
      if (orTotal > 0) {
        const resolveLink = await buildCmsLinkResolver(
          siteId,
          '',
          orRows.map((r) => r.externalLink),
        );
        return {
          list: orRows.map((r) => mapSearchRow(r, tokens, resolveLink)),
          total: orTotal,
          page,
          pageSize,
          tokens,
        };
      }
    }
  }

  // 回退二：整串 ILIKE 模糊匹配标题（title 已建 gin_trgm 索引），兜住词典完全切不准的关键词
  if (keyword.trim().length <= 32) {
    const likeWhere = and(baseWhere, keywordCondition(keyword, [cmsContents.title], 'ilike'));
    const [likeTotal, likeRows] = await Promise.all([
      countMatching(likeWhere),
      withPagination(
        db
          .select({ ...selectShape, rank: sql<number>`0`.as('rank') })
          .from(cmsContents)
          .leftJoin(cmsChannels, eq(cmsContents.channelId, cmsChannels.id))
          .where(likeWhere)
          .orderBy(sql`${cmsContents.publishedAt} desc nulls last`)
          .$dynamic(),
        page,
        pageSize,
      ),
    ]);
    const resolveLink = await buildCmsLinkResolver(
      siteId,
      '',
      likeRows.map((r) => r.externalLink),
    );
    return {
      list: likeRows.map((r) => mapSearchRow(r, [keyword.trim()], resolveLink)),
      total: likeTotal,
      page,
      pageSize,
      tokens,
    };
  }

  return empty;
}

/** 全量重建 search_vector（可按站点过滤），分批处理；onProgress 返回 true 表示请求取消 */
export async function rebuildSearchIndex(options: {
  siteId?: number | null;
  contentIds?: readonly number[];
  batchSize?: number;
  startAfterId?: number;
  onProgress?: (processed: number, total: number, lastId: number) => Promise<boolean | void>;
}): Promise<number> {
  const { siteId, batchSize = 200, onProgress } = options;
  const contentIds = options.contentIds
    ? [...new Set(options.contentIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
    : null;
  if (contentIds && !contentIds.length) return 0;
  const scope = siteId ? eq(cmsContents.siteId, siteId) : undefined;
  const idScope = contentIds ? inArray(cmsContents.id, contentIds) : undefined;
  const total = contentIds ? contentIds.length : await db.$count(cmsContents, scope);
  let processed = 0;
  let lastId = options.startAfterId ?? 0;
  for (;;) {
    const cursor = sql`${cmsContents.id} > ${lastId}`;
    const rows = await db
      .select({
        id: cmsContents.id,
        title: cmsContents.title,
        seoKeywords: cmsContents.seoKeywords,
        summary: cmsContents.summary,
        body: cmsContents.body,
        extend: cmsContents.extend,
        siteId: cmsContents.siteId,
        modelVersionId: cmsContents.modelVersionId,
      })
      .from(cmsContents)
      .where(
        buildWhere(
          scope,
          idScope,
          cursor,
          cmsGenerationContext()?.candidate ? undefined : isNull(cmsContents.lockedAt),
        ),
      )
      .orderBy(cmsContents.id)
      .limit(batchSize);
    if (rows.length === 0) break;
    const versionIds = [...new Set(rows.map((row) => row.modelVersionId).filter((id): id is number => id != null))];
    const versions = versionIds.length
      ? await db
          .select({ id: cmsModelVersions.id, fields: cmsModelVersions.fields })
          .from(cmsModelVersions)
          .where(inArray(cmsModelVersions.id, versionIds))
      : [];
    const searchableByVersion = new Map(
      versions.map((version) => [
        version.id,
        new Set(version.fields.filter((field) => field.searchable).map((field) => field.name)),
      ]),
    );
    for (const row of rows) {
      const searchable = row.modelVersionId ? searchableByVersion.get(row.modelVersionId) : undefined;
      const extendTexts = extendSearchTexts(
        Object.fromEntries(Object.entries(row.extend ?? {}).filter(([key]) => searchable?.has(key))),
      );
      // Rebuilding a derived index must not change the business modification time or audit owner.
      await db.execute(
        sql`UPDATE ${cmsContents} SET search_vector=${buildSearchVector({ ...row, extendTexts })} WHERE ${cmsContents.id}=${row.id}`,
      );
      processed += 1;
      lastId = row.id;
    }
    const cancelled = await onProgress?.(processed, total, lastId);
    if (cancelled === true) break;
  }
  return processed;
}
