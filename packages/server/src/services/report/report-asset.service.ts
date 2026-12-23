import { listOrderBy } from '../../lib/list-order';
import { exactTenantCondition } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import { emptyListResult, listRows } from '../../lib/list-query';
import { randomUUID } from 'node:crypto';
import dayjs from 'dayjs';
import { HTTPException } from 'hono/http-exception';
import { asc, and, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  createReportDashboardSchema,
  createReportDatasetSchema,
  createReportPrintTemplateSchema,
  reportAssetContract,
  reportGridItemSchema,
  reportWidgetSchema,
  reportAssetTemplateSchema,
  reportDeprecationNoticeSchema,
  reportAssetUsageLogSchema,
} from '@zenith/shared/report';
import type { QueryOutputOf } from '@zenith/shared/core';
import type {
  ApplyReportAssetTemplateInput,
  CreateReportAssetTemplateInput,
  CreateReportDeprecationNoticeInput,
  ReportAssetCatalogItem,
  ReportAssetTemplate,
  ReportAssetTemplateType,
  ReportAssetUsageLog,
  ReportAssetUsageSummary,
  ReportDeprecationNotice,
  ReportResourceType,
  UpdateReportAssetTemplateInput,
  UpdateReportDeprecationNoticeInput,
} from '@zenith/shared/report';
import { db } from '../../db';
import {
  managedFiles,
  reportAssetTemplates,
  reportAssetUsageLogs,
  reportDashboards,
  reportDatasets,
  reportDatasources,
  reportDeprecationNotices,
  reportFillTemplates,
  reportFolders,
  reportMetrics,
  reportPrintTemplates,
  users,
} from '../../db/schema';
import { currentUserId } from '../../lib/context';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import {
  formatDateTime,
  formatNullableDateTime,
  parseDateRangeEnd,
  parseDateRangeStart,
  parseDateTimeInput,
} from '../../lib/datetime';
import { pageOffset } from '../../lib/pagination';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { createDashboard, getDashboard, updateDashboardDraft } from './report-dashboard.service';
import { createDataset } from './report-dataset.service';
import { createPrintTemplate } from './report-print.service';
import { reportCreateTenantId, reportScopedWhere, reportTenantScope } from './report-access';
import { ensureReportResourceAccess, listAccessibleReportResourceIds } from './report-resource-acl.service';
import { reportTimeBucketExpression } from './report-time-bucket';
import { defaultReportOwnerId, validateReportResourcePlacement } from './report-resource.service';
import { recordReportAssetUsage } from './report-asset-usage.service';
import { pickEntity } from '../../lib/entity-map';

type AssetTemplateRow = typeof reportAssetTemplates.$inferSelect;
type DeprecationRow = typeof reportDeprecationNotices.$inferSelect;
type UsageRow = typeof reportAssetUsageLogs.$inferSelect;

interface CatalogBasicRow {
  resourceType: ReportResourceType;
  resourceId: number;
  tenantId: number | null;
  name: string;
  ownerId: number | null;
  folderId: number | null;
  lifecycleStatus: string | null;
  status: string | null;
  updatedAt: Date;
}

interface CatalogRowsResult {
  rows: CatalogBasicRow[];
  total: number;
}

const REPORT_ASSET_RESOURCE_TYPES: ReportResourceType[] = [
  'datasource',
  'dataset',
  'dashboard',
  'metric',
  'print_template',
  'fill_template',
  'asset_template',
];

async function resourceAclCondition(resourceTypeColumn: AnyPgColumn, resourceIdColumn: AnyPgColumn): Promise<SQL> {
  const access = await Promise.all(
    REPORT_ASSET_RESOURCE_TYPES.map(async (resourceType) => ({
      resourceType,
      ids: await listAccessibleReportResourceIds(resourceType),
    })),
  );
  const conditions = access.flatMap(({ resourceType, ids }) => {
    if (ids?.length === 0) return [];
    return [
      ids
        ? and(eq(resourceTypeColumn, resourceType), inArray(resourceIdColumn, ids))!
        : eq(resourceTypeColumn, resourceType),
    ];
  });
  return or(...conditions) ?? sql`false`;
}

export function mapReportAssetTemplate(
  row: AssetTemplateRow,
  ownerName?: string | null,
  folderName?: string | null,
): ReportAssetTemplate {
  return pickEntity(reportAssetTemplateSchema, row, {
    folderName: folderName ?? null,
    ownerName: ownerName ?? null,
  });
}

export function mapReportDeprecationNotice(row: DeprecationRow): ReportDeprecationNotice {
  return pickEntity(reportDeprecationNoticeSchema, row);
}

export function mapReportAssetUsageLog(row: UsageRow): ReportAssetUsageLog {
  return pickEntity(reportAssetUsageLogSchema, row);
}

async function catalogRowsForType(
  resourceType: ReportResourceType,
  query: {
    keyword?: string;
    ownerId?: number;
    folderId?: number;
    lifecycle?: string;
    status?: string;
    updatedStart?: Date;
    updatedEnd?: Date;
  },
  limit: number,
  ascending: boolean,
): Promise<CatalogRowsResult> {
  const accessibleIds = await listAccessibleReportResourceIds(resourceType);
  if (accessibleIds && accessibleIds.length === 0) return { rows: [], total: 0 };
  const catalogResourceWhere = (
    columns: {
      id: AnyPgColumn;
      ownerId: AnyPgColumn;
      folderId: AnyPgColumn;
      name: AnyPgColumn;
      updatedAt: AnyPgColumn;
      status?: AnyPgColumn;
    },
    scope: SQL | undefined,
    extra?: SQL | undefined,
  ) =>
    buildWhere(
      scope,
      keywordCondition(query.keyword, [columns.name], 'ilike'),
      accessibleIds ? inArray(columns.id, accessibleIds) : undefined,
      query.ownerId ? eq(columns.ownerId, query.ownerId) : undefined,
      query.folderId ? eq(columns.folderId, query.folderId) : undefined,
      query.updatedStart ? gte(columns.updatedAt, query.updatedStart) : undefined,
      query.updatedEnd ? lte(columns.updatedAt, query.updatedEnd) : undefined,
      columns.status && query.status ? eq(columns.status, query.status) : undefined,
      extra,
    );
  switch (resourceType) {
    case 'datasource': {
      const where = catalogResourceWhere(reportDatasources, reportTenantScope(reportDatasources));
      const [total, rows] = await Promise.all([
        db.$count(reportDatasources, where),
        db
          .select()
          .from(reportDatasources)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportDatasources.updatedAt), desc(reportDatasources.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: null,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'dataset': {
      const where = catalogResourceWhere(reportDatasets, reportTenantScope(reportDatasets));
      const [total, rows] = await Promise.all([
        db.$count(reportDatasets, where),
        db
          .select()
          .from(reportDatasets)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportDatasets.updatedAt), desc(reportDatasets.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: null,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'dashboard': {
      const where = catalogResourceWhere(
        reportDashboards,
        reportTenantScope(reportDashboards),
        query.lifecycle && ['draft', 'published', 'offline'].includes(query.lifecycle)
          ? eq(reportDashboards.lifecycleStatus, query.lifecycle as 'draft' | 'published' | 'offline')
          : undefined,
      );
      const [total, rows] = await Promise.all([
        db.$count(reportDashboards, where),
        db
          .select()
          .from(reportDashboards)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportDashboards.updatedAt), desc(reportDashboards.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: row.lifecycleStatus,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'metric': {
      const where = catalogResourceWhere(
        reportMetrics,
        reportTenantScope(reportMetrics),
        query.lifecycle && ['draft', 'published', 'deprecated'].includes(query.lifecycle)
          ? eq(reportMetrics.lifecycleStatus, query.lifecycle as 'draft' | 'published' | 'deprecated')
          : undefined,
      );
      const [total, rows] = await Promise.all([
        db.$count(reportMetrics, where),
        db
          .select()
          .from(reportMetrics)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportMetrics.updatedAt), desc(reportMetrics.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: row.lifecycleStatus,
          status: null,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'print_template': {
      const where = catalogResourceWhere(reportPrintTemplates, reportTenantScope(reportPrintTemplates));
      const [total, rows] = await Promise.all([
        db.$count(reportPrintTemplates, where),
        db
          .select()
          .from(reportPrintTemplates)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportPrintTemplates.updatedAt), desc(reportPrintTemplates.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: null,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'fill_template': {
      const where = catalogResourceWhere(
        reportFillTemplates,
        reportTenantScope(reportFillTemplates),
        query.status && ['draft', 'published', 'disabled'].includes(query.status)
          ? eq(reportFillTemplates.status, query.status as 'draft' | 'published' | 'disabled')
          : undefined,
      );
      const [total, rows] = await Promise.all([
        db.$count(reportFillTemplates, where),
        db
          .select()
          .from(reportFillTemplates)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportFillTemplates.updatedAt), desc(reportFillTemplates.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: row.status,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case 'asset_template': {
      const where = catalogResourceWhere(reportAssetTemplates, reportTenantScope(reportAssetTemplates));
      const [total, rows] = await Promise.all([
        db.$count(reportAssetTemplates, where),
        db
          .select()
          .from(reportAssetTemplates)
          .where(where)
          .orderBy((ascending ? asc : desc)(reportAssetTemplates.updatedAt), desc(reportAssetTemplates.id))
          .limit(limit),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          resourceType,
          resourceId: row.id,
          tenantId: row.tenantId,
          name: row.name,
          ownerId: row.ownerId,
          folderId: row.folderId,
          lifecycleStatus: null,
          status: row.status,
          updatedAt: row.updatedAt,
        })),
      };
    }
  }
}

export async function listReportAssetCatalog(
  query: Omit<QueryOutputOf<typeof reportAssetContract.catalog>, 'types'> & { types?: ReportResourceType[] },
) {
  const { page, pageSize } = query;
  const updatedStart = parseDateRangeStart(query.updatedStart) ?? undefined;
  const updatedEnd = parseDateRangeEnd(query.updatedEnd) ?? undefined;
  if (updatedStart && updatedEnd && updatedStart > updatedEnd) {
    throw new HTTPException(400, { message: '更新时间范围无效' });
  }
  const types = query.types?.length ? [...new Set(query.types)] : REPORT_ASSET_RESOURCE_TYPES;
  const fetchLimit = pageOffset(page, pageSize) + pageSize;
  const ascending = query.sortBy === 'updatedAt' && query.sortOrder === 'asc';
  const groups = await Promise.all(
    types.map((type) =>
      catalogRowsForType(
        type,
        {
          keyword: query.keyword,
          ownerId: query.ownerId,
          folderId: query.folderId,
          lifecycle: query.lifecycle,
          status: query.status,
          updatedStart,
          updatedEnd,
        },
        fetchLimit,
        ascending,
      ),
    ),
  );
  const direction = ascending ? 1 : -1;
  const rows = groups
    .flatMap((group) => group.rows)
    .sort(
      (left, right) =>
        direction * (left.updatedAt.getTime() - right.updatedAt.getTime()) ||
        left.resourceType.localeCompare(right.resourceType) ||
        right.resourceId - left.resourceId,
    );
  const paged = rows.slice(pageOffset(page, pageSize), pageOffset(page, pageSize) + pageSize);
  const ownerIds = [...new Set(paged.flatMap((row) => (row.ownerId ? [row.ownerId] : [])))];
  const folderIds = [...new Set(paged.flatMap((row) => (row.folderId ? [row.folderId] : [])))];
  const [owners, folders, notices] = await Promise.all([
    ownerIds.length
      ? db
          .select({ id: users.id, username: users.username, nickname: users.nickname })
          .from(users)
          .where(inArray(users.id, ownerIds))
      : [],
    folderIds.length
      ? db
          .select({ id: reportFolders.id, name: reportFolders.name })
          .from(reportFolders)
          .where(inArray(reportFolders.id, folderIds))
      : [],
    paged.length
      ? db
          .select()
          .from(reportDeprecationNotices)
          .where(
            and(
              reportTenantScope(reportDeprecationNotices),
              or(
                ...paged.map((row) =>
                  and(
                    eq(reportDeprecationNotices.resourceType, row.resourceType),
                    eq(reportDeprecationNotices.resourceId, row.resourceId),
                  ),
                ),
              ),
              isNotNull(reportDeprecationNotices.publishedAt),
              lte(reportDeprecationNotices.effectiveAt, new Date()),
              or(isNull(reportDeprecationNotices.expiresAt), gte(reportDeprecationNotices.expiresAt, new Date())),
            ),
          )
      : [],
  ]);
  const ownerMap = new Map(owners.map((row) => [row.id, row.nickname || row.username]));
  const folderMap = new Map(folders.map((row) => [row.id, row.name]));
  const noticeMap = new Map(notices.map((row) => [`${row.resourceType}:${row.resourceId}`, row]));
  const list: ReportAssetCatalogItem[] = paged.map((row) => ({
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    tenantId: row.tenantId,
    name: row.name,
    ownerId: row.ownerId,
    ownerName: row.ownerId ? (ownerMap.get(row.ownerId) ?? null) : null,
    folderId: row.folderId,
    folderName: row.folderId ? (folderMap.get(row.folderId) ?? null) : null,
    lifecycleStatus: row.lifecycleStatus,
    status: row.status,
    deprecationEffectiveAt: formatNullableDateTime(noticeMap.get(`${row.resourceType}:${row.resourceId}`)?.effectiveAt),
    updatedAt: formatDateTime(row.updatedAt),
  }));
  return { list, total: groups.reduce((sum, group) => sum + group.total, 0), page, pageSize };
}

export async function getReportAssetUsageSummary(
  resourceType: ReportResourceType,
  resourceId: number,
  days = 30,
): Promise<ReportAssetUsageSummary> {
  await ensureReportResourceAccess(resourceType, resourceId, 'viewer');
  const startAt = dayjs().subtract(days, 'day').toDate();
  const scope = reportTenantScope(reportAssetUsageLogs);
  const where = buildWhere(
    eq(reportAssetUsageLogs.resourceType, resourceType),
    eq(reportAssetUsageLogs.resourceId, resourceId),
    gte(reportAssetUsageLogs.occurredAt, startAt),
    scope,
  );
  const [usageRows, notice] = await Promise.all([
    db
      .select({
        views: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'view' then 1 else 0 end)::int`,
        queries: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'query' then 1 else 0 end)::int`,
        exports: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'export' then 1 else 0 end)::int`,
        uniqueUsers: sql<number>`count(distinct ${reportAssetUsageLogs.userId})::int`,
        lastUsedAt: sql<Date | null>`max(${reportAssetUsageLogs.occurredAt})`,
      })
      .from(reportAssetUsageLogs)
      .where(where),
    db.query.reportDeprecationNotices.findFirst({
      where: reportScopedWhere(
        reportDeprecationNotices,
        and(
          eq(reportDeprecationNotices.resourceType, resourceType),
          eq(reportDeprecationNotices.resourceId, resourceId),
          isNotNull(reportDeprecationNotices.publishedAt),
        )!,
      ),
      orderBy: desc(reportDeprecationNotices.effectiveAt),
    }),
  ]);
  const usage = usageRows[0];
  return {
    resourceType,
    resourceId,
    views: Number(usage?.views ?? 0),
    queries: Number(usage?.queries ?? 0),
    exports: Number(usage?.exports ?? 0),
    uniqueUsers: Number(usage?.uniqueUsers ?? 0),
    lastUsedAt: formatNullableDateTime(usage?.lastUsedAt),
    deprecated: Boolean(notice && notice.effectiveAt <= new Date()),
    deprecationNotice: notice ? mapReportDeprecationNotice(notice) : null,
  };
}

export async function listTopReportAssets(
  query: QueryOutputOf<typeof reportAssetContract.topAssets>,
): Promise<ReportAssetUsageSummary[]> {
  const { days, limit } = query;
  const startAt = dayjs().subtract(days, 'day').toDate();
  const scope = reportTenantScope(reportAssetUsageLogs);
  const acl = await resourceAclCondition(reportAssetUsageLogs.resourceType, reportAssetUsageLogs.resourceId);
  const rows = await db
    .select({
      resourceType: reportAssetUsageLogs.resourceType,
      resourceId: reportAssetUsageLogs.resourceId,
      count: sql<number>`count(*)::int`,
    })
    .from(reportAssetUsageLogs)
    .where(buildWhere(gte(reportAssetUsageLogs.occurredAt, startAt), acl, ...(scope ? [scope] : [])))
    .groupBy(reportAssetUsageLogs.resourceType, reportAssetUsageLogs.resourceId)
    .orderBy(desc(sql`count(*)`))
    .limit(Math.min(limit * 3, 200));
  const out: ReportAssetUsageSummary[] = [];
  for (const row of rows) {
    try {
      out.push(await getReportAssetUsageSummary(row.resourceType, row.resourceId, days));
      if (out.length >= limit) break;
    } catch (error) {
      if (!(error instanceof HTTPException) || [403, 404].indexOf(error.status) < 0) throw error;
    }
  }
  return out;
}

export async function listInactiveReportAssets(query: QueryOutputOf<typeof reportAssetContract.inactiveAssets>) {
  const { days, page, pageSize } = query;
  const cutoff = dayjs().subtract(days, 'day').toDate();
  const acl = await resourceAclCondition(reportAssetUsageLogs.resourceType, reportAssetUsageLogs.resourceId);
  const usage = await db
    .select({
      resourceType: reportAssetUsageLogs.resourceType,
      resourceId: reportAssetUsageLogs.resourceId,
      lastUsedAt: sql<Date | null>`max(${reportAssetUsageLogs.occurredAt})`,
    })
    .from(reportAssetUsageLogs)
    .where(and(reportTenantScope(reportAssetUsageLogs), acl))
    .groupBy(reportAssetUsageLogs.resourceType, reportAssetUsageLogs.resourceId);
  const map = new Map(usage.map((row) => [`${row.resourceType}:${row.resourceId}`, row.lastUsedAt]));
  const offset = pageOffset(page, pageSize);
  const list: ReportAssetCatalogItem[] = [];
  let total = 0;
  let catalogPage = 1;
  const catalogPageSize = 500;
  while (true) {
    const catalog = await listReportAssetCatalog({ page: catalogPage, pageSize: catalogPageSize });
    for (const row of catalog.list) {
      const last = map.get(`${row.resourceType}:${row.resourceId}`);
      const lastTime = last ? new Date(last instanceof Date ? last : String(last)).getTime() : Number.NaN;
      if (Number.isFinite(lastTime) && lastTime >= cutoff.getTime()) continue;
      if (total >= offset && list.length < pageSize) list.push(row);
      total++;
    }
    if (catalogPage * catalogPageSize >= catalog.total) break;
    catalogPage++;
  }
  return { list, total, page, pageSize };
}

export async function getReportAssetUsageTrend(query: {
  days?: number;
  bucket?: 'hour' | 'day';
  resourceType?: ReportResourceType;
  resourceId?: number;
}) {
  const days = Math.min(Math.max(query.days ?? 30, 1), 90);
  const bucket = query.bucket ?? 'day';
  if (query.resourceType && query.resourceId)
    await ensureReportResourceAccess(query.resourceType, query.resourceId, 'viewer');
  const where = buildWhere(
    gte(reportAssetUsageLogs.occurredAt, dayjs().subtract(days, 'day').toDate()),
    reportTenantScope(reportAssetUsageLogs),
    await resourceAclCondition(reportAssetUsageLogs.resourceType, reportAssetUsageLogs.resourceId),
    query.resourceType ? eq(reportAssetUsageLogs.resourceType, query.resourceType) : undefined,
    query.resourceId ? eq(reportAssetUsageLogs.resourceId, query.resourceId) : undefined,
  );
  const bucketSql = reportTimeBucketExpression(bucket, reportAssetUsageLogs.occurredAt);
  const rows = await db
    .select({
      bucket: bucketSql,
      views: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'view' then 1 else 0 end)::int`,
      queries: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'query' then 1 else 0 end)::int`,
      exports: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'export' then 1 else 0 end)::int`,
      embeds: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'embed' then 1 else 0 end)::int`,
      shares: sql<number>`sum(case when ${reportAssetUsageLogs.action} = 'share' then 1 else 0 end)::int`,
      uniqueUsers: sql<number>`count(distinct ${reportAssetUsageLogs.userId})::int`,
    })
    .from(reportAssetUsageLogs)
    .where(where)
    .groupBy(bucketSql)
    .orderBy(bucketSql);
  return rows.map((row) => ({
    bucket: formatDateTime(row.bucket),
    views: Number(row.views ?? 0),
    queries: Number(row.queries ?? 0),
    exports: Number(row.exports ?? 0),
    embeds: Number(row.embeds ?? 0),
    shares: Number(row.shares ?? 0),
    uniqueUsers: Number(row.uniqueUsers ?? 0),
  }));
}

async function ensureDeprecationNotice(id: number): Promise<DeprecationRow> {
  const rowOrUndefined = await db.query.reportDeprecationNotices.findFirst({
    where: reportScopedWhere(reportDeprecationNotices, eq(reportDeprecationNotices.id, id)),
  });
  const row = requireRow(rowOrUndefined, '弃用公告不存在');
  await ensureReportResourceAccess(row.resourceType, row.resourceId, 'editor');
  return row;
}

async function validateDeprecationReferences(input: {
  resourceType: ReportResourceType;
  resourceId: number;
  replacementResourceType?: ReportResourceType | null;
  replacementResourceId?: number | null;
}) {
  const resource = await ensureReportResourceAccess(input.resourceType, input.resourceId, 'owner');
  if (input.replacementResourceType && input.replacementResourceId) {
    const replacement = await ensureReportResourceAccess(
      input.replacementResourceType,
      input.replacementResourceId,
      'viewer',
    );
    if (replacement.tenantId !== resource.tenantId)
      throw new HTTPException(400, { message: '替代资源必须属于同一租户' });
    if (input.replacementResourceType === input.resourceType && input.replacementResourceId === input.resourceId) {
      throw new HTTPException(400, { message: '替代资源不能指向自身' });
    }
  }
  return resource;
}

export async function listReportDeprecationNotices(query: QueryOutputOf<typeof reportAssetContract.deprecations>) {
  const { page, pageSize } = query;
  const scope = reportTenantScope(reportDeprecationNotices);
  const aclCondition = await resourceAclCondition(
    reportDeprecationNotices.resourceType,
    reportDeprecationNotices.resourceId,
  );
  const where = buildWhere(
    scope,
    aclCondition,
    query.resourceType ? eq(reportDeprecationNotices.resourceType, query.resourceType) : undefined,
    query.resourceId ? eq(reportDeprecationNotices.resourceId, query.resourceId) : undefined,
    query.published !== undefined
      ? query.published
        ? isNotNull(reportDeprecationNotices.publishedAt)
        : isNull(reportDeprecationNotices.publishedAt)
      : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(reportDeprecationNotices, where),
    withPagination(
      db
        .select()
        .from(reportDeprecationNotices)
        .where(where)
        .orderBy(
          ...listOrderBy(query.sortBy ? reportDeprecationNotices[query.sortBy] : undefined, query.sortOrder, [
            desc(reportDeprecationNotices.id),
          ]),
        )
        .$dynamic(),
      page,
      pageSize,
    ),
  ]);
  const list = [];
  for (const row of rows) {
    try {
      await ensureReportResourceAccess(row.resourceType, row.resourceId, 'viewer');
      list.push(mapReportDeprecationNotice(row));
    } catch (error) {
      if (!(error instanceof HTTPException) || error.status !== 403) throw error;
    }
  }
  return { list, total: list.length === rows.length ? total : list.length, page, pageSize };
}

export async function createReportDeprecationNotice(
  input: CreateReportDeprecationNoticeInput,
): Promise<ReportDeprecationNotice> {
  const resource = await validateDeprecationReferences(input);
  const effectiveAtOrUndefined = parseDateTimeInput(input.effectiveAt);
  const expiresAt = parseDateTimeInput(input.expiresAt);
  const effectiveAt = requireRow(effectiveAtOrUndefined, '生效时间无效', 400);
  if (expiresAt && expiresAt <= effectiveAt) throw new HTTPException(400, { message: '过期时间必须晚于生效时间' });
  const [row] = await db
    .insert(reportDeprecationNotices)
    .values({
      tenantId: resource.tenantId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      title: input.title,
      message: input.message,
      replacementResourceType: input.replacementResourceType ?? null,
      replacementResourceId: input.replacementResourceId ?? null,
      effectiveAt,
      expiresAt,
      createdBy: currentUserId(),
      updatedBy: currentUserId(),
    })
    .returning();
  return mapReportDeprecationNotice(row!);
}

export async function updateReportDeprecationNotice(
  id: number,
  input: UpdateReportDeprecationNoticeInput,
): Promise<ReportDeprecationNotice> {
  const existing = await ensureDeprecationNotice(id);
  await validateDeprecationReferences({
    resourceType: existing.resourceType,
    resourceId: existing.resourceId,
    replacementResourceType:
      input.replacementResourceType === undefined ? existing.replacementResourceType : input.replacementResourceType,
    replacementResourceId:
      input.replacementResourceId === undefined ? existing.replacementResourceId : input.replacementResourceId,
  });
  const effectiveAt = input.effectiveAt ? parseDateTimeInput(input.effectiveAt) : existing.effectiveAt;
  const expiresAt = input.expiresAt === undefined ? existing.expiresAt : parseDateTimeInput(input.expiresAt);
  if (!effectiveAt || (expiresAt && expiresAt <= effectiveAt))
    throw new HTTPException(400, { message: '弃用公告时间范围无效' });
  const [row] = await db
    .update(reportDeprecationNotices)
    .set({
      ...input,
      effectiveAt,
      expiresAt,
      updatedBy: currentUserId(),
    })
    .where(eq(reportDeprecationNotices.id, id))
    .returning();
  return mapReportDeprecationNotice(row!);
}

export async function deleteReportDeprecationNotice(id: number): Promise<void> {
  const row = await ensureDeprecationNotice(id);
  if (row.publishedAt) throw new HTTPException(409, { message: '已发布公告请先撤销发布' });
  await db.delete(reportDeprecationNotices).where(eq(reportDeprecationNotices.id, id));
}

export async function publishReportDeprecationNotice(id: number, publish: boolean): Promise<ReportDeprecationNotice> {
  await ensureDeprecationNotice(id);
  const [row] = await db
    .update(reportDeprecationNotices)
    .set({
      publishedAt: publish ? new Date() : null,
      publishedBy: publish ? currentUserId() : null,
      processedAt: null,
      updatedBy: currentUserId(),
    })
    .where(eq(reportDeprecationNotices.id, id))
    .returning();
  return mapReportDeprecationNotice(row!);
}

export async function scanReportDeprecationSunsets(now = new Date()): Promise<number> {
  const rows = await db
    .select()
    .from(reportDeprecationNotices)
    .where(
      and(
        isNotNull(reportDeprecationNotices.publishedAt),
        isNull(reportDeprecationNotices.processedAt),
        lte(reportDeprecationNotices.effectiveAt, now),
      ),
    );
  for (const row of rows) {
    await db
      .update(reportDeprecationNotices)
      .set({ processedAt: now })
      .where(and(eq(reportDeprecationNotices.id, row.id), isNull(reportDeprecationNotices.processedAt)));
  }
  return rows.length;
}

export function validateReportAssetTemplateContent(
  type: ReportAssetTemplateType,
  content: Record<string, unknown>,
): void {
  let result;
  if (type === 'dashboard') {
    result = createReportDashboardSchema.safeParse({
      ...content,
      name: typeof content.name === 'string' ? content.name : '模板仪表盘',
    });
  } else if (type === 'widget') {
    result = reportWidgetSchema.safeParse(content.widget ?? content);
    if (result.success && content.layout !== undefined) result = reportGridItemSchema.safeParse(content.layout);
  } else if (type === 'print') {
    result = createReportPrintTemplateSchema.safeParse({
      ...content,
      name: typeof content.name === 'string' ? content.name : '模板打印报表',
    });
  } else {
    result = createReportDatasetSchema.safeParse({
      ...content,
      name: typeof content.name === 'string' ? content.name : '模板语义模型',
    });
  }
  if (!result.success)
    throw new HTTPException(400, { message: `资产模板内容无效：${result.error.issues[0]?.message ?? '格式错误'}` });
}

async function validateAssetTemplatePlacement(input: {
  ownerId?: number | null;
  folderId?: number | null;
  previewFileId?: string | null;
}) {
  const tenantId = reportCreateTenantId();
  const ownerId = input.ownerId ?? defaultReportOwnerId();
  await validateReportResourcePlacement('asset_template', { ownerId, folderId: input.folderId, tenantId });
  if (input.previewFileId) {
    const tenantWhere = exactTenantCondition(managedFiles.tenantId, tenantId);
    const [fileOrUndefined] = await db
      .select({ id: managedFiles.id })
      .from(managedFiles)
      .where(and(eq(managedFiles.id, input.previewFileId), tenantWhere))
      .limit(1);
    requireRow(fileOrUndefined, '模板预览文件不存在或不属于当前租户', 400);
  }
  return { tenantId, ownerId };
}

async function ensureAssetTemplate(
  id: number,
  role: 'viewer' | 'editor' | 'owner' = 'viewer',
): Promise<AssetTemplateRow> {
  await ensureReportResourceAccess('asset_template', id, role);
  const rowOrUndefined = await db.query.reportAssetTemplates.findFirst({
    where: reportScopedWhere(reportAssetTemplates, eq(reportAssetTemplates.id, id)),
  });
  const row = requireRow(rowOrUndefined, '资产模板不存在');
  return row;
}

export async function listReportAssetTemplates(query: QueryOutputOf<typeof reportAssetContract.templates>) {
  const { page, pageSize } = query;
  const scope = reportTenantScope(reportAssetTemplates);
  const accessibleIds = await listAccessibleReportResourceIds('asset_template');
  if (accessibleIds && !accessibleIds.length) return emptyListResult(page, pageSize);
  const where = buildWhere(
    scope,
    accessibleIds ? inArray(reportAssetTemplates.id, accessibleIds) : undefined,
    keywordCondition(query.keyword, [reportAssetTemplates.name, reportAssetTemplates.code], 'ilike'),
    query.type ? eq(reportAssetTemplates.type, query.type) : undefined,
    query.status ? eq(reportAssetTemplates.status, query.status) : undefined,
  );
  return listRows({
    page,
    pageSize,
    table: reportAssetTemplates,
    where,
    orderBy: listOrderBy(query.sortBy ? reportAssetTemplates[query.sortBy] : undefined, query.sortOrder, [
      desc(reportAssetTemplates.id),
    ]),
    map: (row) => mapReportAssetTemplate(row),
  });
}

export async function getReportAssetTemplate(id: number): Promise<ReportAssetTemplate> {
  return mapReportAssetTemplate(await ensureAssetTemplate(id));
}

export async function createReportAssetTemplate(input: CreateReportAssetTemplateInput): Promise<ReportAssetTemplate> {
  validateReportAssetTemplateContent(input.type, input.content);
  const placement = await validateAssetTemplatePlacement(input);
  try {
    const [row] = await db
      .insert(reportAssetTemplates)
      .values({
        tenantId: placement.tenantId,
        folderId: input.folderId ?? null,
        ownerId: placement.ownerId,
        code: input.code,
        name: input.name,
        type: input.type,
        description: input.description ?? null,
        content: input.content,
        previewFileId: input.previewFileId ?? null,
        status: input.status,
        createdBy: currentUserId(),
        updatedBy: currentUserId(),
      })
      .returning();
    return mapReportAssetTemplate(row!);
  } catch (error) {
    rethrowPgUniqueViolation(error, '资产模板编码已存在');
  }
}

export async function updateReportAssetTemplate(
  id: number,
  input: UpdateReportAssetTemplateInput,
): Promise<ReportAssetTemplate> {
  const existing = await ensureAssetTemplate(id, 'editor');
  const type = input.type ?? existing.type;
  const content = input.content ?? existing.content;
  validateReportAssetTemplateContent(type, content);
  await validateAssetTemplatePlacement({
    ownerId: input.ownerId === undefined ? existing.ownerId : input.ownerId,
    folderId: input.folderId === undefined ? existing.folderId : input.folderId,
    previewFileId: input.previewFileId === undefined ? existing.previewFileId : input.previewFileId,
  });
  const [row] = await db
    .update(reportAssetTemplates)
    .set({
      ...input,
      content,
      version: sql`${reportAssetTemplates.version} + 1`,
      updatedBy: currentUserId(),
    })
    .where(eq(reportAssetTemplates.id, id))
    .returning();
  return mapReportAssetTemplate(row!);
}

export async function deleteReportAssetTemplate(id: number): Promise<void> {
  const existing = await ensureAssetTemplate(id, 'owner');
  const references = await db.$count(
    reportDeprecationNotices,
    and(
      eq(reportDeprecationNotices.replacementResourceType, 'asset_template'),
      eq(reportDeprecationNotices.replacementResourceId, existing.id),
      isNotNull(reportDeprecationNotices.publishedAt),
    ),
  );
  if (references > 0) throw new HTTPException(409, { message: '资产模板仍被已发布的弃用公告引用，不能删除' });
  await db.delete(reportAssetTemplates).where(eq(reportAssetTemplates.id, id));
}

export async function cloneReportAssetTemplate(
  id: number,
  input: { name: string; folderId?: number | null },
): Promise<ReportAssetTemplate> {
  const source = await ensureAssetTemplate(id);
  const placement = await validateAssetTemplatePlacement({
    ownerId: defaultReportOwnerId(),
    folderId: input.folderId,
    previewFileId: source.previewFileId,
  });
  let suffix = 1;
  let code = `${source.code}_copy`;
  while (
    await db.query.reportAssetTemplates.findFirst({
      where: reportScopedWhere(reportAssetTemplates, eq(reportAssetTemplates.code, code)),
    })
  ) {
    suffix++;
    code = `${source.code}_copy_${suffix}`;
  }
  const [row] = await db
    .insert(reportAssetTemplates)
    .values({
      tenantId: placement.tenantId,
      folderId: input.folderId ?? source.folderId,
      ownerId: placement.ownerId,
      code,
      name: input.name,
      type: source.type,
      description: source.description,
      content: source.content,
      previewFileId: source.previewFileId,
      status: source.status,
      createdBy: currentUserId(),
      updatedBy: currentUserId(),
    })
    .returning();
  return mapReportAssetTemplate(row!);
}

export async function applyReportAssetTemplate(id: number, input: ApplyReportAssetTemplateInput) {
  const template = await ensureAssetTemplate(id);
  if (template.status !== 'enabled') throw new HTTPException(400, { message: '资产模板已停用' });
  validateReportAssetTemplateContent(template.type, template.content);
  let resource: { id: number; name: string };
  if (template.type === 'dashboard') {
    const parsed = createReportDashboardSchema.parse({
      ...template.content,
      name: input.name ?? template.name,
      folderId: input.folderId ?? null,
      ownerId: defaultReportOwnerId(),
    });
    resource = await createDashboard(parsed);
  } else if (template.type === 'print') {
    const parsed = createReportPrintTemplateSchema.parse({
      ...template.content,
      name: input.name ?? template.name,
      folderId: input.folderId ?? null,
      ownerId: defaultReportOwnerId(),
    });
    resource = await createPrintTemplate(parsed);
  } else if (template.type === 'semantic_model') {
    const parsed = createReportDatasetSchema.parse({
      ...template.content,
      name: input.name ?? template.name,
      folderId: input.folderId ?? null,
      ownerId: defaultReportOwnerId(),
    });
    resource = await createDataset(parsed);
  } else {
    if (!input.targetResourceId) throw new HTTPException(400, { message: '应用组件模板必须指定目标仪表盘' });
    await ensureReportResourceAccess('dashboard', input.targetResourceId, 'editor');
    const dashboard = await getDashboard(input.targetResourceId, { mode: 'draft' });
    const sourceWidget = reportWidgetSchema.parse(template.content.widget ?? template.content);
    const widgetId = `tpl_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const widget = { ...sourceWidget, i: widgetId };
    const sourceLayout = template.content.layout
      ? reportGridItemSchema.parse(template.content.layout)
      : { i: widgetId, x: 0, y: Math.max(0, ...dashboard.layout.map((item) => item.y + item.h)), w: 6, h: 4 };
    const layout = { ...sourceLayout, i: widgetId };
    const existingWidgets = reportWidgetSchema.array().parse(dashboard.widgets);
    resource = await updateDashboardDraft(dashboard.id, {
      widgets: [...existingWidgets, widget],
      layout: [...dashboard.layout, layout],
      expectedRevision: dashboard.revision,
    });
  }
  await db
    .update(reportAssetTemplates)
    .set({
      usageCount: sql`${reportAssetTemplates.usageCount} + 1`,
    })
    .where(eq(reportAssetTemplates.id, id));
  await recordReportAssetUsage({
    tenantId: template.tenantId,
    resourceType: 'asset_template',
    resourceId: template.id,
    action: 'query',
    scene: 'template_apply',
  });
  const resourceType: ReportResourceType =
    template.type === 'print' ? 'print_template' : template.type === 'semantic_model' ? 'dataset' : 'dashboard';
  return {
    resourceType,
    resourceId: resource.id,
    name: resource.name,
  };
}
