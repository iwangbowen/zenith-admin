import * as z from 'zod';
import { idParam } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { createDriveTagSchema, mergeDriveTagsSchema, updateDriveTagSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const driveTagSchema = z
  .object({
    id: z.int(),
    spaceId: z.int(),
    name: z.string().meta({ example: '重要' }),
    color: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'DriveTag' });

export type DriveTag = z.infer<typeof driveTagSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const driveTagListQuery = z.object({
  spaceId: z.coerce.number().int().positive().meta({ description: '空间 ID', example: 1 }),
});

export const driveTagContract = defineContract(
  '/api/drive/tags',
  {
    list: op.get('/', {
      access: { permission: 'drive:node:list' },
      query: driveTagListQuery,
      response: z.array(driveTagSchema),
      summary: '空间标签',
    }),
    create: op.post('/', {
      command: { type: 'drive.drive.tags.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      body: createDriveTagSchema,
      response: driveTagSchema,
      summary: '新建标签',
    }),
    update: op.put('/{id}', {
      command: { type: 'drive.drive.tags.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      params: idParam,
      body: updateDriveTagSchema,
      response: driveTagSchema,
      summary: '更新标签',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'drive.drive.tags.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      params: idParam,
      summary: '删除标签',
    }),
    merge: op.post('/{id}/merge', {
      command: { type: 'drive.drive.tags.merge', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      params: idParam,
      body: mergeDriveTagsSchema,
      summary: '合并标签及其文件关联',
    }),
  },
  { tags: ['企业网盘-标签'] },
);
