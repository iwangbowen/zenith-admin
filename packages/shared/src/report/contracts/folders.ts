import * as z from 'zod';
import { auditFieldsSchema, idParam } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { lazyRecursive } from '../../core/validation';
import { REPORT_RESOURCE_TYPES } from '../types';
import {
  createReportFolderSchema,
  moveReportFolderSchema,
  reportResourceTypeSchema,
  updateReportFolderSchema,
} from '../validation';
import { reportStatusSchema } from './_common';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportFolderSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    parentId: z.int().nullable(),
    name: z.string(),
    resourceType: z.enum(REPORT_RESOURCE_TYPES),
    ownerId: z.int().nullable(),
    ownerName: z.string().nullable().optional(),
    sort: z.int(),
    status: reportStatusSchema,
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportFolder' });

export type ReportFolder = z.infer<typeof reportFolderSchema>;

/** 资源目录树节点；自引用结构，类型需手写供递归 schema 标注 */
export type ReportFolderTreeNode = ReportFolder & {
  children?: ReportFolderTreeNode[];
  resourceCount?: number;
};

export const reportFolderTreeNodeSchema: z.ZodType<ReportFolderTreeNode> = lazyRecursive(() =>
  reportFolderSchema.extend({
    children: z.array(reportFolderTreeNodeSchema).optional(),
    resourceCount: z.int().optional(),
  }),
).meta({ id: 'ReportFolderTreeNode' });

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const reportFolderTreeQuery = z.object({
  resourceType: reportResourceTypeSchema.optional(),
});

export const reportFolderContract = defineContract(
  '/api/report/folders',
  {
    tree: op.get('/tree', {
      access: { permission: 'report:folder:list' },
      query: reportFolderTreeQuery,
      response: z.array(reportFolderTreeNodeSchema),
      summary: '资源目录树',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'report:folder:list' },
      params: idParam,
      response: reportFolderSchema,
      summary: '资源目录详情',
    }),
    create: op.post('/', {
      command: {
        type: 'report.folders.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:folder:create' },
      audit: '创建报表资源目录',
      body: createReportFolderSchema,
      response: reportFolderSchema,
      summary: '创建资源目录',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'report.folders.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:folder:update' },
      audit: '更新报表资源目录',
      params: idParam,
      body: updateReportFolderSchema,
      response: reportFolderSchema,
      summary: '更新资源目录',
    }),
    move: op.post('/{id}/move', {
      command: { type: 'report.folders.move', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'report:folder:update' },
      audit: '移动报表资源目录',
      params: idParam,
      body: moveReportFolderSchema,
      response: reportFolderSchema,
      summary: '移动资源目录',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'report.folders.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:folder:delete' },
      audit: '删除报表资源目录',
      params: idParam,
      summary: '删除资源目录',
    }),
  },
  { auditModule: '报表资源治理', tags: ['报表资源目录'] },
);
