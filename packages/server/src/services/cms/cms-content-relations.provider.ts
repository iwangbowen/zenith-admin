import { anchorIdsWhere, numericAnchorResolver } from '../platform/relations/anchor-batch';
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { entityRelationRecordFilters, type EntityRelationPage } from '@zenith/shared/platform';
import { relationFilterWhere } from '../platform/relations/filters';
import { formatDateTime } from '../../lib/datetime';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { getDataScopeCondition } from '../../lib/data-scope';
import { buildWhere } from '../../lib/where-helpers';
import { cmsChannels, cmsContents, cmsContentRelations, cmsSites } from '../../db/schema';
import { getAccessibleChannelIds } from './cms-channels.service';
import { getAccessibleSiteIds } from './cms-sites.service';
import type { RelationAccessContext, RelationProvider, VisibleEntityAnchor } from '../platform/relations/types';
import { decodeRelationCursor } from '../platform/relations/cursor';
import { relationPage as page } from '../platform/relations/page';

const emptyPage = (): EntityRelationPage => ({ items: [], nextCursor: null, hasMore: false });
function parseId(key: string): number | null {
  const id = Number(key);
  return /^[1-9]\d*$/.test(key) && Number.isSafeInteger(id) && id <= 2_147_483_647 ? id : null;
}

async function cmsVisibility(access: RelationAccessContext) {
  const [siteIds, channelIds, scope] = await Promise.all([
    getAccessibleSiteIds(),
    getAccessibleChannelIds(),
    getDataScopeCondition({
      currentUserId: access.user.userId,
      executor: access.db,
      deptColumn: cmsContents.deptId,
      ownerColumn: cmsContents.createdBy,
    }),
  ]);
  return buildWhere(
    isNull(cmsContents.deletedAt),
    siteIds !== null ? inArray(cmsContents.siteId, siteIds) : undefined,
    channelIds !== null ? inArray(cmsContents.channelId, channelIds) : undefined,
    scope,
  );
}

async function resolveCmsContents(ids: number[], access: RelationAccessContext): Promise<VisibleEntityAnchor[]> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('cms:content:list'))) return [];
    // CMS is platform-owned; explicit site/channel grants replace a tenant column.
    const rows = await access.db
      .select({
        id: cmsContents.id,
        siteId: cmsContents.siteId,
        channelId: cmsContents.channelId,
        title: cmsContents.title,
      })
      .from(cmsContents)
      .innerJoin(cmsSites, eq(cmsSites.id, cmsContents.siteId))
      .innerJoin(
        cmsChannels,
        and(eq(cmsChannels.id, cmsContents.channelId), eq(cmsChannels.siteId, cmsContents.siteId)),
      )
      .where(buildWhere(anchorIdsWhere(cmsContents.id, ids), await cmsVisibility(access)))
      .limit(ids.length);
    return rows.map((row): VisibleEntityAnchor => ({
      ref: { type: 'cms.content', key: String(row.id) },
      title: row.title.slice(0, 160),
      tenantId: null,
      metadata: { siteId: row.siteId, channelId: row.channelId },
    }));
  });
}

export const cmsContentRelatedProvider: RelationProvider = {
  sourceType: 'cms.content',
  key: 'cms.content.related',
  permissions: ['cms:content:list'],
  descriptor: {
    key: 'cms.content.related',
    labelKey: 'relation.cms.content.related',
    targetTypes: ['cms.content'],
    filters: entityRelationRecordFilters('cms.content'),
    kind: 'direct',
    cardinality: 'many',
    capabilities: { view: true, open: true },
  },
  async list(anchor, { cursor, limit, access, filters }) {
    return runWithCurrentUser(access.user, async () => {
      if (!(await hasPermission('cms:content:list'))) return emptyPage();
      const contentId = parseId(anchor.ref.key);
      const siteId = anchor.metadata?.siteId;
      if (contentId == null || typeof siteId !== 'number' || anchor.tenantId !== null) return emptyPage();
      const beforeId = decodeRelationCursor(cursor);
      const rows = await access.db
        .select({
          id: cmsContents.id,
          title: cmsContents.title,
          contentType: cmsContents.contentType,
          status: cmsContents.status,
          updatedAt: cmsContents.updatedAt,
          channelName: cmsChannels.name,
        })
        .from(cmsContentRelations)
        .innerJoin(cmsContents, eq(cmsContentRelations.relatedId, cmsContents.id))
        .innerJoin(cmsChannels, and(eq(cmsContents.channelId, cmsChannels.id), eq(cmsChannels.siteId, siteId)))
        .where(
          buildWhere(
            eq(cmsContentRelations.contentId, contentId),
            eq(cmsContents.siteId, siteId),
            await cmsVisibility(access),
            relationFilterWhere(filters, {
              keyword: [cmsContents.title],
              status: cmsContents.status,
              occurredAt: cmsContents.updatedAt,
            }),
            beforeId ? lt(cmsContents.id, beforeId) : undefined,
          ),
        )
        .orderBy(desc(cmsContents.id))
        .limit(limit + 1);
      return page(rows, limit, (row) => ({
        ref: { type: 'cms.content', key: String(row.id) },
        relationKey: 'cms.content.related',
        title: row.title.slice(0, 160),
        subtitle: `${row.channelName} · ${row.contentType}`.slice(0, 240),
        status: row.status,
        occurredAt: formatDateTime(row.updatedAt),
        capabilities: { view: true, open: true },
      }));
    });
  },
};

export const cmsContentAnchor = numericAnchorResolver('cms.content', resolveCmsContents);
