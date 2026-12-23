import * as z from 'zod';
import { partialForUpdate } from '../core/validation';
import { REPORT_FIELD_TYPES } from './constants';
import { REPORT_DATASOURCE_TYPES, REPORT_MATERIALIZATION_STRATEGIES, REPORT_WIDGET_TYPES } from './types';
import { entityStatusSchema } from '../core/api-schemas';
import { collectFormulaIdentifiers, reportIdentifierSchema, uniqueReportNames } from './validation-shared';

// ════════════════════════════════════════════════════════════════════════════
// 报表中心（Report Center）
// ════════════════════════════════════════════════════════════════════════════
export const reportDatasourceTypeSchema = z.enum(REPORT_DATASOURCE_TYPES);

export const reportFieldTypeSchema = z.enum(REPORT_FIELD_TYPES);

export const reportWidgetTypeSchema = z.enum(REPORT_WIDGET_TYPES);

/** 字段显示格式化（语义层 lite） */
export const reportFieldFormatSchema = z.object({
  kind: z.enum(['number', 'percent', 'currency', 'date', 'datetime', 'dict']),
  decimals: z.number().int().min(0).max(10).optional(),
  thousands: z.boolean().optional(),
  currencySymbol: z.string().max(8).optional(),
  prefix: z.string().max(16).optional(),
  suffix: z.string().max(16).optional(),
  dictCode: z.string().max(64).optional(),
});

export const reportFieldSchema = z.object({
  name: reportIdentifierSchema('列名'),
  label: z.string().min(1, '显示名不能为空').max(128),
  type: reportFieldTypeSchema.default('string'),
  format: reportFieldFormatSchema.optional(),
});

/** 计算字段（衍生列）*/
export const reportComputedFieldSchema = z.object({
  name: reportIdentifierSchema('计算字段名'),
  label: z.string().min(1).max(128),
  expression: z.string().min(1, '表达式不能为空').max(512),
  type: reportFieldTypeSchema.optional(),
});

/** 数据集参数定义 */
export const reportDatasetParamSchema = z.object({
  name: reportIdentifierSchema('参数名', 64),
  label: z.string().min(1).max(64),
  type: reportFieldTypeSchema.default('string'),
  required: z.boolean().optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
});

// ─── 数据源 ──────────────────────────────────────────────────────────────────
// config 形态随 type 而定（api→{url,method,headers}；sql→{connection:'internal'}），
// 这里用宽松对象，具体形态由 service 按 type 校验。
export const createReportDatasourceSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  ownerId: z.number().int().positive().nullable().optional(),
  folderId: z.number().int().positive().nullable().optional(),
  type: reportDatasourceTypeSchema,
  config: z.record(z.string(), z.unknown()).default({}),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(256).optional(),
});

export const updateReportDatasourceSchema = partialForUpdate(createReportDatasourceSchema);

export type CreateReportDatasourceInput = z.input<typeof createReportDatasourceSchema>;

export type UpdateReportDatasourceInput = z.input<typeof updateReportDatasourceSchema>;

/** 测试数据源连接（外部库）：可带 id（复用已存凭据）或完整 config */
export const reportDatasourceTestSchema = z.object({
  id: z.number().int().positive().optional(),
  type: reportDatasourceTypeSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export type ReportDatasourceTestInput = z.input<typeof reportDatasourceTestSchema>;

export const reportLookupQuerySchema = z.object({
  keyword: z.string().max(64).optional(),
  status: entityStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type ReportLookupQueryInput = z.input<typeof reportLookupQuerySchema>;

export const reportBatchStatusSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(50),
  status: entityStatusSchema,
});

export type ReportBatchStatusSchemaInput = z.input<typeof reportBatchStatusSchema>;

export const reportCloneSchema = z.object({
  name: z.string().min(1).max(64).optional(),
});

export type ReportCloneSchemaInput = z.input<typeof reportCloneSchema>;

// ─── 数据集 ──────────────────────────────────────────────────────────────────
// type 由 datasource 继承，不接受用户传入；content 形态由 service 按 type 校验。
export const reportDatasetMaterializeSchema = z
  .object({
    enabled: z.boolean().default(false),
    cron: z.string().max(64).optional(),
    strategy: z.enum(REPORT_MATERIALIZATION_STRATEGIES).default('full'),
    keyField: reportIdentifierSchema('增量键').nullable().optional(),
    deltaWindowMinutes: z.number().int().positive().max(525_600).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && value.strategy === 'incremental' && !value.keyField) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['keyField'], message: '增量物化必须指定增量键' });
    }
  });

/** 行级权限规则：where 片段禁止分号（防拼接后多语句） */
export const reportRowRuleSchema = z.object({
  roles: z.array(z.string().max(64)).max(32).optional(),
  where: z
    .string()
    .min(1, 'WHERE 片段不能为空')
    .max(512)
    .refine((s) => !s.includes(';'), 'WHERE 片段不能包含分号'),
  enabled: z.boolean().optional(),
  remark: z.string().max(128).optional(),
});

function refineDatasetDefinition(
  value: {
    fields?: Array<{ name: string }>;
    params?: Array<{ name: string }>;
    computedFields?: Array<{ name: string; expression: string }>;
  },
  ctx: z.RefinementCtx,
) {
  const fields = value.fields ?? [];
  const params = value.params ?? [];
  const computedFields = value.computedFields ?? [];
  uniqueReportNames(fields, '字段', ctx, 'fields');
  uniqueReportNames(params, '参数', ctx, 'params');
  uniqueReportNames(computedFields, '计算字段', ctx, 'computedFields');

  const fieldNames = new Set(fields.map((item) => item.name));
  const computedNames = new Set(computedFields.map((item) => item.name));
  for (const [index, item] of computedFields.entries()) {
    if (fieldNames.has(item.name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['computedFields', index, 'name'],
        message: `计算字段名与已有字段重复：${item.name}`,
      });
    }
    for (const ref of collectFormulaIdentifiers(item.expression)) {
      if (!fieldNames.has(ref) && !computedNames.has(ref)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['computedFields', index, 'expression'],
          message: `表达式引用了未声明字段：${ref}`,
        });
      }
    }
  }
}

const reportDatasetSchemaBase = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  ownerId: z.number().int().positive().nullable().optional(),
  folderId: z.number().int().positive().nullable().optional(),
  datasourceId: z.number().int().positive('请选择数据源'),
  content: z.record(z.string(), z.unknown()).default({}),
  fields: z.array(reportFieldSchema).default([]),
  params: z.array(reportDatasetParamSchema).default([]),
  computedFields: z.array(reportComputedFieldSchema).default([]),
  cacheTtl: z.number().int().min(0).max(86_400).default(0),
  materialize: reportDatasetMaterializeSchema.optional(),
  rowRules: z.array(reportRowRuleSchema).max(32).default([]),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(256).optional(),
});

export const createReportDatasetSchema = reportDatasetSchemaBase.superRefine(refineDatasetDefinition);

export const updateReportDatasetSchema = partialForUpdate(reportDatasetSchemaBase).superRefine(refineDatasetDefinition);

export type CreateReportDatasetInput = z.input<typeof createReportDatasetSchema>;

export type UpdateReportDatasetInput = z.input<typeof updateReportDatasetSchema>;

/** 试跑预览（不落库）：用未保存的数据源+content 直接取数 */
export const reportDatasetPreviewSchema = z.object({
  datasourceId: z.number().int().positive('请选择数据源'),
  content: z.record(z.string(), z.unknown()).default({}),
  params: z.record(z.string(), z.unknown()).optional(),
  computedFields: z.array(reportComputedFieldSchema).optional(),
  limit: z.number().int().min(1).max(1000).default(100),
});

export type ReportDatasetPreviewInput = z.input<typeof reportDatasetPreviewSchema>;
