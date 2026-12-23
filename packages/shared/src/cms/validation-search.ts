import * as z from 'zod';
import { partialForUpdate } from '../core/validation';
import { CMS_SEARCH_DICTIONARY_WORD_PATTERN } from './constants';
import { entityStatusSchema } from '../core/api-schemas';

// ─── CMS P3 Batch1 Schema ─────────────────────────────────────────────────────
export const createCmsSearchWordSchema = z.object({
  siteId: z.number().int().positive(),
  word: z
    .string()
    .trim()
    .min(1, '词条不能为空')
    .max(50)
    .regex(CMS_SEARCH_DICTIONARY_WORD_PATTERN, '词条仅允许字母、数字、中文及 _ + . # -，且不能包含空白'),
  type: z.enum(['extension', 'stop']).default('extension'),
  synonyms: z.array(z.string().trim().min(1).max(50).regex(CMS_SEARCH_DICTIONARY_WORD_PATTERN)).max(20).default([]),
  groupName: z.string().trim().min(1).max(100).default('默认分组'),
  weight: z.number().int().min(1).max(999999).default(1000),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(200).nullable().optional(),
});

export const updateCmsSearchWordSchema = partialForUpdate(createCmsSearchWordSchema).omit({ siteId: true });

export const batchUpdateCmsSearchWordsSchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(1000),
    status: entityStatusSchema.optional(),
    groupName: z.string().trim().min(1).max(100).optional(),
  })
  .refine((value) => value.status !== undefined || value.groupName !== undefined, {
    message: '至少指定一个批量更新字段',
  });

export const createCmsHotwordGroupSchema = z.object({
  siteId: z.number().int().positive(),
  name: z.string().trim().min(1).max(100),
  sort: z.number().int().default(0),
  status: entityStatusSchema.default('enabled'),
});

export const updateCmsHotwordGroupSchema = partialForUpdate(createCmsHotwordGroupSchema).omit({ siteId: true });

export const createCmsHotwordSchema = z.object({
  siteId: z.number().int().positive(),
  groupId: z.number().int().positive().nullable().optional(),
  keyword: z.string().trim().min(1).max(100),
  sort: z.number().int().default(0),
  status: entityStatusSchema.default('enabled'),
});

export const updateCmsHotwordSchema = partialForUpdate(createCmsHotwordSchema).omit({ siteId: true });

export type CreateCmsSearchWordInput = z.input<typeof createCmsSearchWordSchema>;

export type UpdateCmsSearchWordInput = z.input<typeof updateCmsSearchWordSchema>;

export type BatchUpdateCmsSearchWordsInput = z.input<typeof batchUpdateCmsSearchWordsSchema>;

export type CreateCmsHotwordGroupInput = z.input<typeof createCmsHotwordGroupSchema>;

export type UpdateCmsHotwordGroupInput = z.input<typeof updateCmsHotwordGroupSchema>;

export type CreateCmsHotwordInput = z.input<typeof createCmsHotwordSchema>;

export type UpdateCmsHotwordInput = z.input<typeof updateCmsHotwordSchema>;
