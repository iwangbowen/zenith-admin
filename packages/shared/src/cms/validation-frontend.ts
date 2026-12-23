import * as z from 'zod';
import { partialForUpdate } from '../core/validation';
import { CMS_PUBLISH_ACTIONS, CMS_PUBLISH_TARGET_TYPES } from './constants';
import { entityStatusSchema } from '../core/api-schemas';
import { cmsAssetUrlSchema, cmsDirectHrefSchema, cmsLinkUrlSchema, cmsSlugRegex } from './validation-shared';

// ─── CMS 发布中心 ─────────────────────────────────────────────────────────────
const cmsTemplateCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/, '编码须以小写字母开头，仅含小写字母、数字、中划线');

export const submitCmsPublishSchema = z
  .object({
    siteId: z.number().int().positive(),
    targetType: z.enum(CMS_PUBLISH_TARGET_TYPES),
    contentIds: z.array(z.number().int().positive()).max(500).optional(),
    channelId: z.number().int().positive().optional(),
    pageId: z.number().int().positive().optional(),
    pageSlug: cmsTemplateCodeSchema.max(100).optional(),
    /** 路径/slug 变更时携带的旧静态路径，用于删除失效产物 */
    pageRemovePath: z.string().max(220).optional(),
    pageIsHome: z.boolean().optional(),
    pageRemoved: z.boolean().optional(),
    themeCode: cmsTemplateCodeSchema.max(50).optional(),
    reason: z.string().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.targetType === 'content' || value.targetType === 'contents') && !value.contentIds?.length) {
      ctx.addIssue({ code: 'custom', path: ['contentIds'], message: '内容发布必须选择内容' });
    }
    if (value.targetType === 'content' && value.contentIds?.length && value.contentIds.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['contentIds'], message: '单内容发布必须且只能选择一条内容' });
    }
    if (value.targetType === 'channel' && !value.channelId) {
      ctx.addIssue({ code: 'custom', path: ['channelId'], message: '栏目发布必须选择栏目' });
    }
    if (value.targetType === 'page' && !value.pageId && !value.pageSlug) {
      ctx.addIssue({ code: 'custom', path: ['pageId'], message: '页面发布必须选择页面或提供页面标识' });
    }
  });

export const batchCmsPublishActionSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(CMS_PUBLISH_ACTIONS),
});

export type SubmitCmsPublishInput = z.input<typeof submitCmsPublishSchema>;

// ─── CMS P2 Schema ────────────────────────────────────────────────────────────
export const createCmsRedirectSchema = z.object({
  siteId: z.number().int().positive(),
  fromPath: z.string().min(1, '来源路径不能为空').max(500).regex(/^\//, '来源路径须以 / 开头'),
  toUrl: cmsLinkUrlSchema.min(1, '目标地址不能为空'),
  redirectType: z.union([z.literal(301), z.literal(302)]).default(301),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(200).nullable().optional(),
});

export const updateCmsRedirectSchema = partialForUpdate(createCmsRedirectSchema).omit({ siteId: true });

export const createCmsLinkWordSchema = z.object({
  siteId: z.number().int().positive(),
  keyword: z.string().min(1, '关键词不能为空').max(50),
  url: cmsDirectHrefSchema.min(1, '链接地址不能为空'),
  maxReplaces: z.number().int().min(1).max(10).default(1),
  status: entityStatusSchema.default('enabled'),
});

export const updateCmsLinkWordSchema = partialForUpdate(createCmsLinkWordSchema).omit({ siteId: true });

export const createCmsAdSlotSchema = z.object({
  siteId: z.number().int().positive(),
  code: z.string().min(1, '标识不能为空').max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'),
  name: z.string().min(1, '名称不能为空').max(100),
  remark: z.string().max(200).nullable().optional(),
});

export const updateCmsAdSlotSchema = partialForUpdate(createCmsAdSlotSchema).omit({ siteId: true });

export const createCmsAdSchema = z.object({
  slotId: z.number().int().positive(),
  name: z.string().min(1, '广告名称不能为空').max(100),
  image: cmsAssetUrlSchema.nullable().optional(),
  linkUrl: cmsDirectHrefSchema.nullable().optional(),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  sort: z.number().int().default(0),
  status: entityStatusSchema.default('enabled'),
});

export const updateCmsAdSchema = partialForUpdate(createCmsAdSchema);

export const cleanupCmsAdEventsSchema = z.object({
  siteId: z.number().int().positive().optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
});

export const cmsFormFieldSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(50)
      .regex(/^[a-z][a-z0-9-]*$/, '字段标识须以小写字母开头，仅含小写字母/数字/中划线'),
    label: z.string().min(1).max(100),
    fieldType: z.enum(['text', 'textarea', 'select', 'radio', 'email', 'mobile', 'url', 'number']).default('text'),
    required: z.boolean().default(false),
    options: z
      .array(z.object({ label: z.string().max(100), value: z.string().max(100) }))
      .nullable()
      .optional(),
    minLength: z.number().int().min(0).max(2000).nullable().optional(),
    maxLength: z.number().int().min(1).max(2000).nullable().optional(),
    pattern: z
      .string()
      .max(200)
      .refine((value) => !/[\0\r\n]/.test(value), '规则不能包含控制字符或换行')
      .nullable()
      .optional(),
    min: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
    errorMessage: z.string().max(200).nullable().optional(),
  })
  .superRefine((field, ctx) => {
    if (field.minLength != null && field.maxLength != null && field.minLength > field.maxLength) {
      ctx.addIssue({ code: 'custom', path: ['maxLength'], message: '最大长度不能小于最小长度' });
    }
    if (field.min != null && field.max != null && field.min > field.max) {
      ctx.addIssue({ code: 'custom', path: ['max'], message: '最大值不能小于最小值' });
    }
  });

const cmsFormFieldsSchema = z.array(cmsFormFieldSchema).superRefine((fields, ctx) => {
  const seen = new Map<string, number>();
  fields.forEach((field, index) => {
    const previous = seen.get(field.name);
    if (previous !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'name'],
        message: `字段标识不能重复（已在第 ${previous + 1} 项使用）`,
      });
    } else {
      seen.set(field.name, index);
    }
  });
});

const cmsFormBaseSchema = z.object({
  siteId: z.number().int().positive(),
  code: z.string().min(1, '表单标识不能为空').max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'),
  name: z.string().min(1, '表单名称不能为空').max(100),
  fields: cmsFormFieldsSchema.min(1, '至少配置一个字段').default([]),
  successMessage: z.string().max(255).nullable().optional(),
  notifyEmail: z.string().max(255).nullable().optional(),
  captchaProvider: z.enum(['inherit', 'none', 'math', 'turnstile']).default('inherit'),
  turnstileSiteKey: z.string().max(200).nullable().optional(),
  turnstileSecret: z.string().max(500).nullable().optional(),
  status: entityStatusSchema.default('enabled'),
});

export const createCmsFormSchema = cmsFormBaseSchema.superRefine((form, ctx) => {
  if (form.captchaProvider === 'turnstile' && !form.turnstileSiteKey?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['turnstileSiteKey'], message: 'Turnstile Site Key 不能为空' });
  }
});

export const updateCmsFormSchema = partialForUpdate(cmsFormBaseSchema).omit({ siteId: true });

export const createCmsSensitiveWordSchema = z.object({
  word: z.string().min(1, '敏感词不能为空').max(50),
  replaceWith: z.string().max(50).nullable().optional(),
  status: entityStatusSchema.default('enabled'),
});

export const updateCmsSensitiveWordSchema = partialForUpdate(createCmsSensitiveWordSchema);

export const createCmsErrorProneWordSchema = z.object({
  word: z.string().min(1, '易错词不能为空').max(50),
  correction: z.string().min(1, '正确写法不能为空').max(50),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(200).nullable().optional(),
});

export const updateCmsErrorProneWordSchema = partialForUpdate(createCmsErrorProneWordSchema);

export type CreateCmsRedirectInput = z.input<typeof createCmsRedirectSchema>;

export type UpdateCmsRedirectInput = z.input<typeof updateCmsRedirectSchema>;

export type CreateCmsLinkWordInput = z.input<typeof createCmsLinkWordSchema>;

export type UpdateCmsLinkWordInput = z.input<typeof updateCmsLinkWordSchema>;

export type CreateCmsAdSlotInput = z.input<typeof createCmsAdSlotSchema>;

export type UpdateCmsAdSlotInput = z.input<typeof updateCmsAdSlotSchema>;

export type CreateCmsAdInput = z.input<typeof createCmsAdSchema>;

export type UpdateCmsAdInput = z.input<typeof updateCmsAdSchema>;

export type CleanupCmsAdEventsInput = z.input<typeof cleanupCmsAdEventsSchema>;

export type CmsFormFieldInput = z.input<typeof cmsFormFieldSchema>;

export type CreateCmsFormInput = z.input<typeof createCmsFormSchema>;

export type UpdateCmsFormInput = z.input<typeof updateCmsFormSchema>;

export type CreateCmsSensitiveWordInput = z.input<typeof createCmsSensitiveWordSchema>;

export type UpdateCmsSensitiveWordInput = z.input<typeof updateCmsSensitiveWordSchema>;

export type CreateCmsErrorProneWordInput = z.input<typeof createCmsErrorProneWordSchema>;

export type UpdateCmsErrorProneWordInput = z.input<typeof updateCmsErrorProneWordSchema>;
