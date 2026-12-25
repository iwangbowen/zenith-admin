import * as z from 'zod';
import {
  auditFieldsSchema,
  batchIdsBody,
  dateRangeQuery,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  SHORT_LINK_BIZ_TYPES,
  SHORT_LINK_REDIRECT_TYPES,
  SHORT_LINK_STATS_MAX_DAYS,
  SHORT_LINK_BIZ_TYPE_OPTIONS,
} from '../constants';
import {
  batchUpdateShortLinkStatusSchema,
  createShortLinkSchema,
  ensureShortLinkSchema,
  updateShortLinkSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const shortLinkSchema = z
  .object({
    id: z.int(),
    code: z.string().meta({ example: 'aB3xY7k' }),
    shortUrl: z
      .string()
      .meta({ description: '完整短链地址（服务端按 PUBLIC_BASE_URL 拼装）', example: 'https://example.com/s/aB3xY7k' }),
    targetUrl: z.string().meta({ example: 'https://example.com/landing?from=sms' }),
    title: z.string().nullable(),
    redirectType: z.enum(SHORT_LINK_REDIRECT_TYPES),
    status: entityStatusSchema,
    expiresAt: z.string().nullable().meta({ description: 'YYYY-MM-DD HH:mm:ss；null = 永久有效' }),
    expired: z.boolean().meta({ description: '是否已过期（服务端按当前时间计算）' }),
    maxVisits: z.int().nullable(),
    password: z.string().nullable(),
    utmSource: z.string().nullable(),
    utmMedium: z.string().nullable(),
    utmCampaign: z.string().nullable(),
    utmTerm: z.string().nullable(),
    utmContent: z.string().nullable(),
    bizType: z.enum(SHORT_LINK_BIZ_TYPES),
    bizRef: z.string().nullable(),
    remark: z.string().nullable(),
    totalPv: z.int(),
    lastVisitAt: z.string().nullable(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ShortLink' });

export type ShortLink = z.infer<typeof shortLinkSchema>;

// ─── 访问统计 ────────────────────────────────────────────────────────────────

export const shortLinkTrendPointSchema = z
  .object({
    date: z.string().meta({ description: 'YYYY-MM-DD' }),
    pv: z.int(),
    uv: z.int(),
  })
  .meta({ id: 'ShortLinkTrendPoint' });

export type ShortLinkTrendPoint = z.infer<typeof shortLinkTrendPointSchema>;

export const shortLinkDimensionItemSchema = z
  .object({
    name: z.string(),
    count: z.int(),
  })
  .meta({ id: 'ShortLinkDimensionItem' });

export type ShortLinkDimensionItem = z.infer<typeof shortLinkDimensionItemSchema>;

export const shortLinkStatsSchema = z
  .object({
    totals: z.object({
      pv: z.int(),
      uv: z.int(),
      todayPv: z.int(),
      todayUv: z.int(),
    }),
    trend: z.array(shortLinkTrendPointSchema),
    devices: z.array(shortLinkDimensionItemSchema),
    browsers: z.array(shortLinkDimensionItemSchema),
    regions: z.array(shortLinkDimensionItemSchema),
    referers: z.array(shortLinkDimensionItemSchema),
  })
  .meta({ id: 'ShortLinkStats' });

export type ShortLinkStats = z.infer<typeof shortLinkStatsSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const shortLinkSortFields = ['totalPv', 'expiresAt', 'createdAt'] as const;

export const shortLinkListQuery = paginationQuery.extend({
  sortBy: z.enum(shortLinkSortFields).optional().meta({ description: '排序字段，默认按短链 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('短码 / 标题 / 目标地址'),
  status: entityStatusQuery,
  bizType: queryEnum(SHORT_LINK_BIZ_TYPES, { options: SHORT_LINK_BIZ_TYPE_OPTIONS }),
  ...dateRangeQuery('创建时间'),
});

export const shortLinkStatsQuery = z.object({
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(SHORT_LINK_STATS_MAX_DAYS)
    .optional()
    .meta({ description: '统计窗口天数，默认 30' }),
});

export const shortLinkContract = defineContract(
  '/api/short-links',
  {
    list: op.get('/', {
      access: { permission: 'shortlink:link:list' },
      query: shortLinkListQuery,
      response: paginated(shortLinkSchema),
      summary: '短链列表',
    }),
    removeBatch: op.delete('/batch', {
      command: {
        type: 'short-link.short-links.remove-batch',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:delete' },
      audit: '批量删除短链',
      body: batchIdsBody,
      summary: '批量删除短链',
    }),
    batchUpdateStatus: op.put('/batch/status', {
      command: {
        type: 'short-link.short-links.batch-update-status',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:update' },
      audit: '批量更新短链状态',
      body: batchUpdateShortLinkStatusSchema,
      summary: '批量启用/禁用短链',
    }),
    ensure: op.post('/ensure', {
      command: {
        type: 'short-link.short-links.ensure',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:create' },
      audit: '业务对象生成短链',
      body: ensureShortLinkSchema,
      response: shortLinkSchema,
      summary: '为业务对象幂等获取短链（同 bizType+bizRef 复用）',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'shortlink:link:list' },
      params: idParam,
      response: shortLinkSchema,
      summary: '获取短链详情',
    }),
    stats: op.get('/{id}/stats', {
      access: { permission: 'shortlink:stats:view' },
      params: idParam,
      query: shortLinkStatsQuery,
      response: shortLinkStatsSchema,
      summary: '短链访问统计（趋势/设备/地域/来源）',
    }),
    create: op.post('/', {
      command: {
        type: 'short-link.short-links.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:create' },
      audit: '创建短链',
      body: createShortLinkSchema,
      response: shortLinkSchema,
      summary: '创建短链',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'short-link.short-links.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:update' },
      audit: '更新短链',
      params: idParam,
      body: updateShortLinkSchema,
      response: shortLinkSchema,
      summary: '更新短链',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'short-link.short-links.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'shortlink:link:delete' },
      audit: '删除短链',
      params: idParam,
      summary: '删除短链',
    }),
  },
  { auditModule: '短链管理', tags: ['短链管理'], feature: 'growth' },
);
