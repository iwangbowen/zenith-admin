/** CMS sitemap/robots 生成（原 cms-static.service.ts）。 */
import { db } from '../../../db';
import { cmsChannels, cmsContents, cmsContentTags } from '../../../db/schema';
import type { CmsSiteRow } from '../../../db/schema';
import { formatIso8601 } from '../../../lib/datetime';
import { getEffectivelyEnabledCmsChannelIds } from '../cms-channel-visibility.service';
import { cmsGenerationNow } from '../cms-generation-context';
import { channelUrl, contentUrl, tagUrl, customPageUrl, siteOrigin, listSiteTags } from '../cms-render.service';
import { buildCmsSitemapDocument } from '../cms-sitemap';
import type { CmsUrlChannel } from '../cms-urls';
import { eq, and, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';

// ─── sitemap / robots ─────────────────────────────────────────────────────────
/** 生成站点 sitemap.xml 或分片（首页 + 栏目首屏 + 已发布内容）。 */
export async function generateSitemapXml(site: CmsSiteRow, part?: number): Promise<string> {
  const origin = siteOrigin(site) ?? '';
  const entries: { loc: string; lastmod: string | null; priority: string }[] = [];
  entries.push({ loc: `${origin}/`, lastmod: formatIso8601(cmsGenerationNow()), priority: '1.0' });
  const effectiveChannelIds = await getEffectivelyEnabledCmsChannelIds(site.id);

  const channels = await db
    .select()
    .from(cmsChannels)
    .where(
      and(
        eq(cmsChannels.siteId, site.id),
        eq(cmsChannels.status, 'enabled'),
        effectiveChannelIds.size > 0 ? inArray(cmsChannels.id, [...effectiveChannelIds]) : sql`false`,
      ),
    );
  const channelPathMap = new Map<number, CmsUrlChannel>();
  for (const ch of channels) {
    channelPathMap.set(ch.id, { path: ch.path, detailPathRule: ch.detailPathRule });
    if (ch.type === 'link') continue;
    entries.push({
      loc: `${origin}${channelUrl('', ch.path, 1)}`,
      lastmod: formatIso8601(ch.updatedAt),
      priority: '0.8',
    });
  }

  const contents = await db
    .select({
      id: cmsContents.id,
      slug: cmsContents.slug,
      staticPath: cmsContents.staticPath,
      channelId: cmsContents.channelId,
      updatedAt: cmsContents.updatedAt,
      publishedAt: cmsContents.publishedAt,
      createdAt: cmsContents.createdAt,
      externalLink: cmsContents.externalLink,
    })
    .from(cmsContents)
    .where(
      and(
        eq(cmsContents.siteId, site.id),
        eq(cmsContents.status, 'published'),
        isNull(cmsContents.deletedAt),
        isNull(cmsContents.archivedAt),
        or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
        effectiveChannelIds.size > 0 ? inArray(cmsContents.channelId, [...effectiveChannelIds]) : sql`false`,
      ),
    )
    .orderBy(cmsContents.id);
  for (const row of contents) {
    if (row.externalLink?.trim()) continue;
    const urlChannel = channelPathMap.get(row.channelId);
    if (!urlChannel) continue;
    entries.push({
      loc: `${origin}${contentUrl('', urlChannel, row)}`,
      lastmod: formatIso8601(row.updatedAt),
      priority: '0.6',
    });
  }

  // 标签聚合页
  const publicTagRows =
    effectiveChannelIds.size > 0
      ? await db
          .select({ tagId: cmsContentTags.tagId })
          .from(cmsContentTags)
          .innerJoin(cmsContents, eq(cmsContentTags.contentId, cmsContents.id))
          .where(
            and(
              eq(cmsContents.siteId, site.id),
              eq(cmsContents.status, 'published'),
              isNull(cmsContents.deletedAt),
              isNull(cmsContents.archivedAt),
              or(isNull(cmsContents.expireAt), gt(cmsContents.expireAt, cmsGenerationNow())),
              inArray(cmsContents.channelId, [...effectiveChannelIds]),
            ),
          )
      : [];
  const publicTagIds = new Set(publicTagRows.map((row) => row.tagId));
  const tags = await listSiteTags(site.id);
  for (const tag of tags) {
    if (!publicTagIds.has(tag.id)) continue;
    entries.push({ loc: `${origin}${tagUrl('', tag.slug, 1)}`, lastmod: null, priority: '0.4' });
  }

  // 可视化搭建页面
  const { listPublishedPages } = await import('../cms-pages.service');
  for (const page of await listPublishedPages(site.id)) {
    if (page.isHome) continue; // 首页接管已由 '/' 收录
    entries.push({
      loc: `${origin}${customPageUrl('', page)}`,
      lastmod: formatIso8601(page.updatedAt),
      priority: '0.7',
    });
  }

  const xml = buildCmsSitemapDocument(entries, origin, part);
  if (!xml) throw new HTTPException(404, { message: 'Sitemap 分片不存在' });
  return xml;
}

export function buildRobotsTxt(site: CmsSiteRow): string {
  if (site.robots?.trim()) return site.robots;
  const origin = siteOrigin(site);
  return ['User-agent: *', 'Allow: /', ...(origin ? [`Sitemap: ${origin}/sitemap.xml`] : []), ''].join('\n');
}
