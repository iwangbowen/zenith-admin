import * as z from 'zod';
import { httpUrl } from '../core/validation';
import { entityStatusSchema } from '../core/api-schemas';

// ─── CMS 采集规则（CMS 为平台级全局模块）──────────────────────────────────────
export const createCmsCollectRuleSchema = z
  .object({
    siteId: z.number().int().positive(),
    channelId: z.number().int().positive(),
    name: z.string().min(1).max(100),
    listUrl: httpUrl().max(500),
    pageStart: z.number().int().min(1).default(1),
    pageEnd: z.number().int().min(1).default(1),
    listSelector: z.string().min(1).max(200),
    titleSelector: z.string().min(1).max(200),
    bodySelector: z.string().min(1).max(200),
    summarySelector: z.string().max(200).nullish(),
    coverSelector: z.string().max(200).nullish(),
    removeSelectors: z.array(z.string().max(200)).max(20).default([]),
    autoPublish: z.boolean().default(false),
    localizeImages: z.boolean().default(false),
    maxItems: z.number().int().min(1).max(200).default(50),
    status: entityStatusSchema.default('enabled'),
    remark: z.string().max(200).nullish(),
  })
  .refine((value) => value.pageEnd >= value.pageStart, {
    message: '结束页不能小于起始页',
    path: ['pageEnd'],
  });

export const updateCmsCollectRuleSchema = z.object({
  channelId: z.number().int().positive().optional(),
  name: z.string().min(1).max(100).optional(),
  listUrl: httpUrl().max(500).optional(),
  pageStart: z.number().int().min(1).optional(),
  pageEnd: z.number().int().min(1).optional(),
  listSelector: z.string().min(1).max(200).optional(),
  titleSelector: z.string().min(1).max(200).optional(),
  bodySelector: z.string().min(1).max(200).optional(),
  summarySelector: z.string().max(200).nullish(),
  coverSelector: z.string().max(200).nullish(),
  removeSelectors: z.array(z.string().max(200)).max(20).optional(),
  autoPublish: z.boolean().optional(),
  localizeImages: z.boolean().optional(),
  maxItems: z.number().int().min(1).max(200).optional(),
  status: entityStatusSchema.optional(),
  remark: z.string().max(200).nullish(),
});

export type CreateCmsCollectRuleInput = z.input<typeof createCmsCollectRuleSchema>;

export type UpdateCmsCollectRuleInput = z.input<typeof updateCmsCollectRuleSchema>;
