import * as z from 'zod';
import { httpUrl, partialForUpdate } from '../core/validation';
import { isHttpUrlTemplate, isSafeLinkUrlTemplate } from '../core/url';
import {
  REPORT_DASHBOARD_LIFECYCLE_STATUSES,
  REPORT_DASHBOARD_VERSION_SOURCES,
  REPORT_FILTER_TYPES,
} from './constants';
import { entityStatusSchema } from '../core/api-schemas';
import { REPORT_SORT_FIELD_RE } from './validation-shared';
import { reportWidgetTypeSchema } from './validation-datasets';

// ─── 仪表盘 ──────────────────────────────────────────────────────────────────
export const reportGridItemSchema = z.object({
  i: z.string().min(1),
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(1),
  h: z.number().int().min(1),
  minW: z.number().int().min(1).optional(),
  minH: z.number().int().min(1).optional(),
});

export const reportCanvasItemSchema = z.object({
  i: z.string().min(1),
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int().min(1),
  h: z.number().int().min(1),
  z: z.number().int().optional(),
});

export const reportWidgetSchema = z
  .object({
    i: z.string().min(1),
    type: reportWidgetTypeSchema,
    title: z.string().max(128).default(''),
    datasetId: z.number().int().positive().nullable().optional(),
    metricId: z.number().int().positive().nullable().optional(),
    options: z.record(z.string(), z.unknown()).default({}),
    paramBindings: z.array(z.object({ filterId: z.string(), param: z.string() })).optional(),
    interaction: z.object({ enabled: z.boolean().optional(), setFilterId: z.string().optional() }).optional(),
    drilldown: z
      .object({
        enabled: z.boolean().optional(),
        type: z.enum(['fields', 'dashboard', 'url']).optional(),
        fields: z.array(z.string()).optional(),
        targetDashboardId: z.number().int().positive().nullable().optional(),
        /** 外链下钻模板（`{value}` 占位）：只允许 http(s)，杜绝 javascript: / data: 存储型 XSS */
        url: z
          .string()
          .max(2048)
          .refine((value) => value === '' || isHttpUrlTemplate(value), '下钻地址仅支持 http(s) URL')
          .optional(),
        paramName: z.string().optional(),
      })
      .optional(),
    style: z
      .object({
        background: z.string().optional(),
        showHeader: z.boolean().optional(),
        borderless: z.boolean().optional(),
      })
      .optional(),
    page: z.number().int().min(1).max(50).optional(),
  })
  .superRefine((value, ctx) => {
    // image / iframe 组件的 src 会被直接渲染：iframe 只允许 http(s)，图片额外允许站内路径（`${filter}` 占位先行替换）
    if (
      (value.type === 'image' || value.type === 'iframe') &&
      typeof value.options.src === 'string' &&
      value.options.src.trim()
    ) {
      const src = value.options.src.trim();
      const ok = value.type === 'iframe' ? isHttpUrlTemplate(src) : isSafeLinkUrlTemplate(src);
      if (!ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['options', 'src'],
          message: value.type === 'iframe' ? '网页地址仅支持 http(s) URL' : '图片地址仅支持 http(s) URL 或站内路径',
        });
      }
    }
    if (!value.metricId) return;
    if (value.datasetId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasetId'], message: '指标组件不能同时绑定数据集' });
    }
    if (!['kpi', 'gauge', 'flipper', 'liquid'].includes(value.type)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['metricId'], message: '当前组件类型不支持指标数据源' });
    }
  });

export const reportFilterTypeSchema = z.enum(REPORT_FILTER_TYPES);

export const reportFilterSchema = z.object({
  id: z.string().min(1),
  label: z.string().max(64),
  type: reportFilterTypeSchema,
  defaultValue: z.unknown().optional(),
  optionSource: z
    .object({
      kind: z.enum(['static', 'dataset']),
      options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
      datasetId: z.number().int().positive().nullable().optional(),
      valueField: z.string().optional(),
      labelField: z.string().optional(),
    })
    .optional(),
  width: z.number().int().min(1).max(24).optional(),
});

export const reportScreenConfigSchema = z.object({
  width: z.number().int().min(320).max(10000),
  height: z.number().int().min(240).max(10000),
  background: z.string().optional(),
  backgroundImage: z.string().max(2_000_000, '套打背景图不能超过 2MB').optional(),
  scaleMode: z.enum(['fit', 'width', 'full']).optional(),
});

export const reportDashboardConfigSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  layoutMode: z.enum(['grid', 'canvas']).optional(),
  screen: z.boolean().optional(),
  screenConfig: reportScreenConfigSchema.optional(),
  refreshInterval: z.number().int().min(0).optional(),
  carousel: z
    .object({
      enabled: z.boolean().optional(),
      pageCount: z.number().int().min(1).max(50).optional(),
      intervalSec: z.number().int().min(0).max(3600).optional(),
      showDots: z.boolean().optional(),
    })
    .optional(),
  embed: z
    .object({
      allowedOrigins: z
        .array(
          httpUrl()
            .max(2048)
            .refine((value) => {
              try {
                const url = new URL(value);
                return (
                  (url.protocol === 'http:' || url.protocol === 'https:') &&
                  !url.username &&
                  !url.password &&
                  !url.search &&
                  !url.hash &&
                  (url.pathname === '' || url.pathname === '/')
                );
              } catch {
                return false;
              }
            }, '必须是精确的 http(s) Origin'),
        )
        .max(50)
        .optional(),
      readOnly: z.boolean().optional(),
    })
    .optional(),
});

export const reportDashboardLifecycleStatusSchema = z.enum(REPORT_DASHBOARD_LIFECYCLE_STATUSES);

export const createReportDashboardSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  ownerId: z.number().int().positive().nullable().optional(),
  folderId: z.number().int().positive().nullable().optional(),
  layout: z.array(reportGridItemSchema).default([]),
  canvasLayout: z.array(reportCanvasItemSchema).default([]),
  widgets: z.array(reportWidgetSchema).default([]),
  filters: z.array(reportFilterSchema).default([]),
  config: reportDashboardConfigSchema.default({}),
  categoryId: z.number().int().positive().nullable().optional(),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(256).optional(),
});

export const updateReportDashboardSchema = partialForUpdate(createReportDashboardSchema).extend({
  expectedRevision: z.number().int().positive(),
});

export type CreateReportDashboardInput = z.input<typeof createReportDashboardSchema>;

export type UpdateReportDashboardInput = z.input<typeof updateReportDashboardSchema>;

export const reportDashboardViewModeSchema = z.enum(['auto', 'draft', 'published']).default('auto');

/** 批量获取仪表盘详情（视图模式随查询） */
export const reportDashboardBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(50),
  mode: reportDashboardViewModeSchema.optional(),
});

export type ReportDashboardBatchInput = z.input<typeof reportDashboardBatchSchema>;

/** 预警 / 订阅的批量启停（enabled 布尔而非 status 枚举） */
export const reportBatchEnabledSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(50),
  enabled: z.boolean(),
});

export type ReportBatchEnabledInput = z.input<typeof reportBatchEnabledSchema>;

export const reportDashboardLifecycleActionSchema = z.object({
  expectedRevision: z.number().int().positive(),
  remark: z.string().max(256).optional(),
});

export type ReportDashboardLifecycleActionInput = z.input<typeof reportDashboardLifecycleActionSchema>;

// ─── 取数（带参数）──────────────────────────────────────────────────────────
export const reportDatasetQuerySchema = z
  .object({
    limit: z.number().int().min(1).max(5000).optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(500).optional(),
    sortField: z.string().regex(REPORT_SORT_FIELD_RE, '排序字段格式不正确').optional(),
    sortOrder: z.enum(['asc', 'desc']).optional(),
    timeoutMs: z.number().int().min(100).max(300_000).optional(),
    maxRows: z.number().int().positive().max(1_000_000).optional(),
    maxBytes: z.number().int().positive().max(1_073_741_824).optional(),
    concurrencyKey: z.string().min(1).max(128).optional(),
    quotaKey: z.string().min(1).max(128).optional(),
  })
  .superRefine((value, ctx) => {
    const hasPaging = value.page !== undefined || value.pageSize !== undefined;
    if (hasPaging && (value.page === undefined || value.pageSize === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'page 与 pageSize 需同时提供',
        path: [value.page === undefined ? 'page' : 'pageSize'],
      });
    }
  });

export const reportDatasetDataBodySchema = reportDatasetQuerySchema.extend({
  params: z.record(z.string(), z.unknown()).optional(),
});

export type ReportDatasetQueryOptions = z.output<typeof reportDatasetQuerySchema>;

export type ReportDatasetDataInput = z.input<typeof reportDatasetDataBodySchema>;

export const reportDashboardDataBodySchema = z.object({
  filters: z.record(z.string(), z.unknown()).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
  widgetQueries: z.record(z.string(), reportDatasetQuerySchema).optional(),
});

export type ReportDashboardDataInput = z.input<typeof reportDashboardDataBodySchema>;

// ─── 仪表盘分类 ──────────────────────────────────────────────────────────────
export const createReportCategorySchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  sort: z.number().int().default(0),
  remark: z.string().max(256).optional(),
});

export const updateReportCategorySchema = partialForUpdate(createReportCategorySchema);

export type CreateReportCategoryInput = z.input<typeof createReportCategorySchema>;

export type UpdateReportCategoryInput = z.input<typeof updateReportCategorySchema>;

// ─── 版本 ──────────────────────────────────────────────────────────────────
export const createReportVersionSchema = z.object({ remark: z.string().max(256).optional() });

export type CreateReportVersionInput = z.input<typeof createReportVersionSchema>;

export const reportVersionDiffQuerySchema = z.object({
  left: z.coerce.number().int().min(0),
  right: z.coerce.number().int().min(0),
});

export const restoreReportVersionSchema = z.object({
  expectedRevision: z.number().int().positive(),
});

export const reportDashboardVersionSourceSchema = z.enum(REPORT_DASHBOARD_VERSION_SOURCES);

// ─── AI 自然语言取数（NL2SQL）────────────────────────────────────────────────
export const reportNl2SqlSchema = z.object({
  question: z.string().min(1, '请描述你想查询的数据').max(1000),
  datasetId: z.number().int().positive().optional(),
});

export type ReportNl2SqlInput = z.input<typeof reportNl2SqlSchema>;

// ─── 仪表盘评论 ──────────────────────────────────────────────────────────────
export const createReportCommentSchema = z.object({
  widgetId: z.string().max(64).nullable().optional(),
  parentId: z.number().int().positive().nullable().optional(),
  content: z.string().min(1, '评论内容不能为空').max(1000),
});

export type CreateReportCommentInput = z.input<typeof createReportCommentSchema>;

export const updateReportCommentSchema = z.object({
  content: z.string().min(1, '评论内容不能为空').max(1000),
});

export const resolveReportCommentSchema = z.object({
  resolved: z.boolean(),
});

export const reportCommentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  widgetId: z.string().max(64).optional(),
});

export const updateReportMobileDashboardPreferenceSchema = z.object({
  compactMode: z.boolean().optional(),
  hiddenWidgetIds: z.array(z.string().min(1).max(64)).max(200).optional(),
  widgetOrder: z.array(z.string().min(1).max(64)).max(200).optional(),
  defaultFilterValues: z.record(z.string(), z.unknown()).optional(),
  refreshInterval: z.number().int().min(0).max(86_400).optional(),
});

export type UpdateReportMobileDashboardPreferenceInput = z.input<typeof updateReportMobileDashboardPreferenceSchema>;
