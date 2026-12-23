import * as z from 'zod';
import { partialForUpdate } from '../core/validation';
import { REPORT_PRINT_ENTITY_KINDS, REPORT_PRINT_SOURCE_TYPES } from './types';
import { entityStatusSchema } from '../core/api-schemas';
import { reportIdentifierSchema } from './validation-shared';
import { reportDatasetParamSchema } from './validation-datasets';

// ─── 类 Excel 打印报表 ────────────────────────────────────────────────────────
export const reportPrintCellStyleSchema = z.object({
  fontFamily: z.string().max(128).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  fontSize: z.number().optional(),
  color: z.string().optional(),
  background: z.string().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  border: z
    .union([
      z.boolean(),
      z.object({
        top: z
          .object({
            style: z.enum(['thin', 'medium', 'dashed', 'dotted', 'double']).optional(),
            color: z.string().optional(),
          })
          .optional(),
        right: z
          .object({
            style: z.enum(['thin', 'medium', 'dashed', 'dotted', 'double']).optional(),
            color: z.string().optional(),
          })
          .optional(),
        bottom: z
          .object({
            style: z.enum(['thin', 'medium', 'dashed', 'dotted', 'double']).optional(),
            color: z.string().optional(),
          })
          .optional(),
        left: z
          .object({
            style: z.enum(['thin', 'medium', 'dashed', 'dotted', 'double']).optional(),
            color: z.string().optional(),
          })
          .optional(),
      }),
    ])
    .optional(),
  wrap: z.boolean().optional(),
});

export const reportPrintCellSchema = z.object({
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  v: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  s: reportPrintCellStyleSchema.optional(),
  kind: z.enum(['text', 'formula', 'image', 'qrcode', 'barcode', 'subreport']).optional(),
  formula: z.string().max(2048).optional(),
  numFmt: z.string().max(128).optional(),
  image: z
    .object({
      src: z.string().min(1).max(2800000),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      fit: z.enum(['contain', 'cover']).optional(),
      alt: z.string().max(256).optional(),
    })
    .optional(),
  datasetKey: reportIdentifierSchema('数据集绑定键', 64).optional(),
  subreport: z
    .object({
      templateId: z.number().int().positive(),
      datasetKey: reportIdentifierSchema('子报表数据集绑定键', 64).optional(),
      paramBindings: z
        .record(reportIdentifierSchema('子报表参数名'), reportIdentifierSchema('父模板参数名'))
        .optional(),
    })
    .optional(),
});

export const reportPrintMergeSchema = z.object({
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  rowSpan: z.number().int().min(1),
  colSpan: z.number().int().min(1),
});

export const reportPrintGridSchema = z
  .object({
    rows: z.number().int().min(0).max(5000),
    cols: z.number().int().min(0).max(300),
    colWidths: z.array(z.number()).optional(),
    rowHeights: z.array(z.number()).optional(),
    cells: z.array(reportPrintCellSchema).max(100000).default([]),
    merges: z.array(reportPrintMergeSchema).max(10000).optional(),
  })
  .superRefine((value, ctx) => {
    value.cells.forEach((cell, index) => {
      if (cell.row >= value.rows || cell.col >= value.cols) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['cells', index], message: '单元格坐标超出网格范围' });
      }
    });
    (value.merges ?? []).forEach((merge, index) => {
      if (merge.row + merge.rowSpan > value.rows || merge.col + merge.colSpan > value.cols) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['merges', index], message: '合并区域超出网格范围' });
      }
    });
  });

export const reportPrintRowRangeSchema = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(0),
  })
  .refine((value) => value.end >= value.start, { message: '结束行不能小于开始行' });

export const reportPrintPageConfigSchema = z
  .object({
    paper: z.enum(['A4', 'A3', 'A5', 'Letter']).optional(),
    orientation: z.enum(['portrait', 'landscape']).optional(),
    margin: z.object({ top: z.number(), right: z.number(), bottom: z.number(), left: z.number() }).optional(),
    header: z.string().max(512).optional(),
    footer: z.string().max(512).optional(),
    backgroundImage: z.string().max(2800000).optional(),
    pageBreaks: z.array(z.number().int().positive()).optional(),
    repeatHeaderRows: reportPrintRowRangeSchema.nullable().optional(),
    rowsPerPage: z.number().int().positive().max(10000).optional(),
    calculateRowsPerPage: z.boolean().optional(),
    detailDirection: z.enum(['vertical', 'horizontal', 'crosstab']).optional(),
    crosstab: z
      .object({
        rowFields: z.array(reportIdentifierSchema('交叉表行字段')).min(1).max(20),
        columnFields: z.array(reportIdentifierSchema('交叉表列字段')).min(1).max(20),
        valueFields: z
          .array(
            z.object({
              field: reportIdentifierSchema('交叉表值字段'),
              aggregate: z.enum(['sum', 'avg', 'max', 'min', 'count']),
              label: z.string().min(1).max(128).optional(),
            }),
          )
          .min(1)
          .max(20)
          .optional(),
        valueField: reportIdentifierSchema('交叉表值字段').optional(),
        aggregate: z.enum(['sum', 'avg', 'max', 'min', 'count']).optional(),
        showRowTotals: z.boolean().optional(),
        showColumnTotals: z.boolean().optional(),
        emptyValue: z.union([z.string(), z.number(), z.null()]).optional(),
        nullLabel: z.string().max(128).optional(),
        headerRow: z.number().int().min(0).optional(),
        dataRow: z.number().int().min(0).optional(),
        totalRow: z.number().int().min(0).optional(),
        startColumn: z.number().int().min(0).optional(),
      })
      .superRefine((value, ctx) => {
        if (!value.valueFields?.length && (!value.valueField || !value.aggregate)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['valueFields'], message: '交叉表至少需要一个值字段' });
        }
      })
      .optional(),
    groupByFields: z.array(z.string().min(1).max(128)).optional(),
    groupHeaderRows: reportPrintRowRangeSchema.nullable().optional(),
    groupFooterRows: reportPrintRowRangeSchema.nullable().optional(),
    pageSubtotalRows: reportPrintRowRangeSchema.nullable().optional(),
    totalRows: reportPrintRowRangeSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.detailDirection === 'crosstab' && !value.crosstab) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['crosstab'], message: '交叉表方向必须提供交叉表配置' });
    }
  });

export const reportPrintSheetSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  datasetKey: reportIdentifierSchema('Sheet 数据集绑定键', 64).optional(),
  grid: reportPrintGridSchema,
  pageConfig: reportPrintPageConfigSchema.optional(),
  repeatBlocks: z
    .array(
      z.object({
        id: reportIdentifierSchema('重复块 ID', 64),
        datasetKey: reportIdentifierSchema('重复块数据集绑定键', 64),
        range: reportPrintRowRangeSchema,
      }),
    )
    .max(32)
    .optional(),
});

export const reportPrintContentSchema = z
  .object({
    workbook: z.unknown().optional(),
    grid: reportPrintGridSchema.optional(),
    sheets: z.array(reportPrintSheetSchema).optional(),
    /**
     * 实体模板（sourceType=entity）在渲染时由业务实体所属域注入的数据集键（如 instance / form / tasks），
     * 声明后单元格与重复块即可引用；数据集模板不使用
     */
    entityDatasets: z.array(reportIdentifierSchema('实体数据集键', 64)).max(64).optional(),
    datasetBindings: z
      .array(
        z.object({
          key: reportIdentifierSchema('数据集绑定键', 64),
          datasetId: z.number().int().positive(),
          params: z.record(z.string(), z.unknown()).optional(),
          paramBindings: z
            .record(reportIdentifierSchema('目标数据集参数名'), reportIdentifierSchema('打印模板参数名'))
            .optional(),
          rowLimit: z.number().int().min(1).max(5000).optional(),
          parentKey: reportIdentifierSchema('父数据集绑定键', 64).nullable().optional(),
          parentField: reportIdentifierSchema('父关联字段').nullable().optional(),
          childField: reportIdentifierSchema('子关联字段').nullable().optional(),
        }),
      )
      .max(32)
      .optional(),
  })
  .superRefine((value, ctx) => {
    const bindings = value.datasetBindings ?? [];
    const keys = new Set<string>();
    for (const [index, binding] of bindings.entries()) {
      const normalizedKey = binding.key.toLowerCase();
      if (normalizedKey === 'main' || normalizedKey.startsWith('__')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['datasetBindings', index, 'key'],
          message: '数据集绑定键不能使用保留名称 main 或 __ 前缀',
        });
      }
      if (keys.has(normalizedKey)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['datasetBindings', index, 'key'],
          message: '数据集绑定键不能重复',
        });
      }
      keys.add(normalizedKey);
      const relationFields = [binding.parentKey, binding.parentField, binding.childField];
      const relationFieldCount = relationFields.filter((field) => field != null).length;
      if (relationFieldCount !== 0 && relationFieldCount !== 3) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['datasetBindings', index],
          message: '父子数据集关联必须同时提供父 key、父字段和子字段',
        });
      }
      if (
        binding.parentKey &&
        binding.parentKey.toLowerCase() !== 'main' &&
        !bindings.some((item) => item.key.toLowerCase() === binding.parentKey?.toLowerCase())
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['datasetBindings', index, 'parentKey'],
          message: '父数据集绑定不存在',
        });
      }
      if (binding.parentKey?.toLowerCase() === normalizedKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['datasetBindings', index, 'parentKey'],
          message: '数据集绑定不能关联自身',
        });
      }
    }
    for (const [index, sheet] of (value.sheets ?? []).entries()) {
      const validKeys = new Set(['main', ...keys, ...(value.entityDatasets ?? []).map((key) => key.toLowerCase())]);
      if (sheet.datasetKey && !validKeys.has(sheet.datasetKey.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sheets', index, 'datasetKey'],
          message: 'Sheet 引用了不存在的数据集绑定',
        });
      }
      const repeatIds = new Set<string>();
      for (const [blockIndex, block] of (sheet.repeatBlocks ?? []).entries()) {
        if (!validKeys.has(block.datasetKey.toLowerCase())) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sheets', index, 'repeatBlocks', blockIndex, 'datasetKey'],
            message: '重复块引用了不存在的数据集绑定',
          });
        }
        if (block.range.end >= sheet.grid.rows) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sheets', index, 'repeatBlocks', blockIndex, 'range'],
            message: '重复块行范围超出 Sheet 网格',
          });
        }
        const normalizedId = block.id.toLowerCase();
        if (repeatIds.has(normalizedId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sheets', index, 'repeatBlocks', blockIndex, 'id'],
            message: '重复块 ID 不能重复',
          });
        }
        repeatIds.add(normalizedId);
        if (
          (sheet.repeatBlocks ?? [])
            .slice(0, blockIndex)
            .some((other) => block.range.start <= other.range.end && other.range.start <= block.range.end)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sheets', index, 'repeatBlocks', blockIndex, 'range'],
            message: '重复块行范围不能重叠',
          });
        }
      }
      for (const [cellIndex, cell] of sheet.grid.cells.entries()) {
        for (const [path, referencedKey] of [
          ['datasetKey', cell.datasetKey],
          ['subreport', cell.subreport?.datasetKey],
        ] as const) {
          if (referencedKey && !validKeys.has(referencedKey.toLowerCase())) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['sheets', index, 'grid', 'cells', cellIndex, path],
              message: '单元格引用了不存在的数据集绑定',
            });
          }
        }
      }
    }
  });

export const createReportPrintTemplateSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  ownerId: z.number().int().positive().nullable().optional(),
  folderId: z.number().int().positive().nullable().optional(),
  datasetId: z.number().int().positive().nullable().optional(),
  /** dataset = 绑定报表数据集取数；entity = 渲染时由业务实体所属域注入数据集（如审批单） */
  sourceType: z.enum(REPORT_PRINT_SOURCE_TYPES).default('dataset'),
  /** sourceType=entity 时必填：实体类型，决定设计器字段目录与渲染数据集 */
  entityKind: z.enum(REPORT_PRINT_ENTITY_KINDS).nullable().optional(),
  /** 实体模板的设计时参照（workflow_instance → 流程定义 ID），为空表示通用模板 */
  entityRefId: z.number().int().positive().nullable().optional(),
  content: reportPrintContentSchema.default({}),
  params: z.array(reportDatasetParamSchema).default([]),
  pageConfig: reportPrintPageConfigSchema.default({}),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(256).optional(),
});

export const updateReportPrintTemplateSchema = partialForUpdate(createReportPrintTemplateSchema);

export type CreateReportPrintTemplateInput = z.input<typeof createReportPrintTemplateSchema>;

export type UpdateReportPrintTemplateInput = z.input<typeof updateReportPrintTemplateSchema>;

/** 渲染（取数填充）入参 */
export const reportPrintRenderSchema = z.object({
  params: z.record(z.string(), z.unknown()).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
});

export type ReportPrintRenderInput = z.input<typeof reportPrintRenderSchema>;
