import * as z from 'zod';
import { partialForUpdate } from '../core/validation';

// ─── CMS 素材中心（P2）────────────────────────────────────────────────────────
export const updateCmsResourceSchema = z.object({
  name: z.string().min(1, '素材名称不能为空').max(255).optional(),
  remark: z.string().max(200).nullable().optional(),
  folderId: z.number().int().positive().nullable().optional(),
});

export const createCmsResourceFolderSchema = z.object({
  siteId: z.number().int().positive(),
  parentId: z.number().int().positive().nullable().default(null),
  name: z.string().trim().min(1, '文件夹名称不能为空').max(100),
  sort: z.number().int().default(0),
});

export const updateCmsResourceFolderSchema = partialForUpdate(createCmsResourceFolderSchema).omit({ siteId: true });

export const moveCmsResourcesSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(1000),
  folderId: z.number().int().positive().nullable(),
});

/** 图片裁剪（像素坐标，基于原图） */
export const cropCmsResourceSchema = z.object({
  left: z.number().int().min(0),
  top: z.number().int().min(0),
  width: z.number().int().min(8, '裁剪宽度至少 8px'),
  height: z.number().int().min(8, '裁剪高度至少 8px'),
});

export type UpdateCmsResourceInput = z.input<typeof updateCmsResourceSchema>;

export type CropCmsResourceInput = z.input<typeof cropCmsResourceSchema>;

export type CreateCmsResourceFolderInput = z.input<typeof createCmsResourceFolderSchema>;

export type UpdateCmsResourceFolderInput = z.input<typeof updateCmsResourceFolderSchema>;

export type MoveCmsResourcesInput = z.input<typeof moveCmsResourcesSchema>;
