import * as z from 'zod';
import { dateTimeStringSchema, partialForUpdate } from '../core/validation';
import { CMS_DISTRIBUTION_CONFLICT_STRATEGIES, CMS_DISTRIBUTION_MODES, CMS_SITE_INHERITABLE_FIELDS } from './constants';
import { entityStatusSchema } from '../core/api-schemas';
import { cmsSlugRegex } from './validation-shared';

export const cmsSiteInheritanceSchema = z.object({
  seoTitle: z.boolean().default(false),
  seoKeywords: z.boolean().default(false),
  seoDescription: z.boolean().default(false),
  staticMode: z.boolean().default(false),
  reviewMode: z.boolean().default(false),
  webhook: z.boolean().default(false),
  cdn: z.boolean().default(false),
  theme: z.boolean().default(false),
  themeConfig: z.boolean().default(false),
  templates: z.boolean().default(false),
});

export const createCmsSiteSchema = z.object({
  parentId: z.number().int().positive().nullable().default(null),
  inheritance: cmsSiteInheritanceSchema.default({
    seoTitle: false,
    seoKeywords: false,
    seoDescription: false,
    staticMode: false,
    reviewMode: false,
    webhook: false,
    cdn: false,
    theme: false,
    themeConfig: false,
    templates: false,
  }),
  name: z.string().min(1, '站点名称不能为空').max(100),
  code: z.string().min(1, '站点标识不能为空').max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'),
  domain: z.string().max(255).nullable().optional(),
  aliasDomains: z.array(z.string().max(255)).default([]),
  isDefault: z.boolean().default(false),
  title: z.string().max(200).nullable().optional(),
  keywords: z.string().max(500).nullable().optional(),
  description: z.string().max(1000).nullable().optional(),
  logo: z.string().max(500).nullable().optional(),
  favicon: z.string().max(500).nullable().optional(),
  icp: z.string().max(100).nullable().optional(),
  copyright: z.string().max(255).nullable().optional(),
  theme: z.string().max(50).default('default'),
  staticMode: z.enum(['dynamic', 'hybrid', 'static']).default('hybrid'),
  /** 站点级扩展模型与其字段值 */
  modelId: z.number().int().positive().nullable().optional(),
  extend: z.record(z.string(), z.unknown()).default({}),
  robots: z.string().max(4000).nullable().optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().default(0),
  remark: z.string().max(500).nullable().optional(),
});

/**
 * parentId / inheritance 分别经 move / inheritance 专用接口变更，不在通用更新中开放；
 * theme 切换仅允许内置主题（服务端校验注册表），变更后 bump themeRevision。
 */
export const updateCmsSiteSchema = partialForUpdate(createCmsSiteSchema.omit({ parentId: true, inheritance: true }));

export const moveCmsSiteSchema = z.object({
  parentId: z.number().int().positive().nullable(),
});

export const updateCmsSiteInheritanceSchema = partialForUpdate(cmsSiteInheritanceSchema).refine(
  (value) =>
    Object.keys(value).some((key) =>
      CMS_SITE_INHERITABLE_FIELDS.includes(key as (typeof CMS_SITE_INHERITABLE_FIELDS)[number]),
    ),
  {
    message: '至少提交一个继承项',
  },
);

/** 站点内容策略（cms_sites.settings 的受控子集，逐项可缺省） */
export const cmsSiteOpsSettingsSchema = partialForUpdate(
  z.object({
    publishedContentEditable: z.boolean(),
    recycleKeepDays: z.number().int().min(0).max(3650),
    maxPageOnContentPublish: z.number().int().min(0).max(1000),
    autoReplaceSensitiveWords: z.boolean(),
    autoReplaceErrorProneWords: z.boolean(),
    autoCoverFromBody: z.boolean(),
  }),
);

export type CmsSiteOpsSettingsInput = z.input<typeof cmsSiteOpsSettingsSchema>;

export const cmsDistributionFiltersSchema = z
  .object({
    statuses: z.array(z.literal('published')).min(1).default(['published']),
    contentTypes: z.array(z.enum(['article', 'album', 'media', 'link'])).default([]),
    keyword: z.string().max(100).nullable().default(null),
    publishedFrom: dateTimeStringSchema.nullable().default(null),
    publishedTo: dateTimeStringSchema.nullable().default(null),
  })
  .refine((value) => !value.publishedFrom || !value.publishedTo || value.publishedFrom <= value.publishedTo, {
    message: '发布时间范围无效',
    path: ['publishedTo'],
  });

const cmsDistributionRuleBaseSchema = z.object({
  name: z.string().trim().min(1, '规则名称不能为空').max(100),
  sourceSiteId: z.number().int().positive(),
  sourceChannelId: z.number().int().positive().nullable().default(null),
  targetSiteId: z.number().int().positive(),
  targetChannelId: z.number().int().positive(),
  mode: z.enum(CMS_DISTRIBUTION_MODES).default('copy'),
  conflictStrategy: z.enum(CMS_DISTRIBUTION_CONFLICT_STRATEGIES).default('skip'),
  filters: cmsDistributionFiltersSchema.default({
    statuses: ['published'],
    contentTypes: [],
    keyword: null,
    publishedFrom: null,
    publishedTo: null,
  }),
  scheduleCron: z.string().trim().min(5).max(100).nullable().default(null),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(500).nullable().default(null),
});

function validateCmsDistributionRuleShape(
  value: Partial<z.infer<typeof cmsDistributionRuleBaseSchema>>,
  ctx: z.RefinementCtx,
): void {
  if (value.sourceSiteId === value.targetSiteId) {
    ctx.addIssue({ code: 'custom', path: ['targetSiteId'], message: '来源站点与目标站点不能相同' });
  }
  if (value.mode === 'scheduled' && !value.scheduleCron) {
    ctx.addIssue({ code: 'custom', path: ['scheduleCron'], message: '定时同步必须配置 Cron 表达式' });
  }
  if (value.mode !== 'scheduled' && value.scheduleCron) {
    ctx.addIssue({ code: 'custom', path: ['scheduleCron'], message: '仅定时同步模式可配置 Cron 表达式' });
  }
}

export const createCmsDistributionRuleSchema = cmsDistributionRuleBaseSchema.superRefine(
  validateCmsDistributionRuleShape,
);

export const updateCmsDistributionRuleSchema = partialForUpdate(cmsDistributionRuleBaseSchema).superRefine(
  validateCmsDistributionRuleShape,
);

export const submitCmsSiteGroupPublishSchema = z.object({
  rootSiteId: z.number().int().positive(),
  reason: z.string().trim().max(500).nullable().default(null),
});

export type CmsSiteInheritanceInput = z.input<typeof cmsSiteInheritanceSchema>;

export type UpdateCmsSiteInheritanceInput = z.input<typeof updateCmsSiteInheritanceSchema>;

export type MoveCmsSiteInput = z.input<typeof moveCmsSiteSchema>;

export type CreateCmsDistributionRuleInput = z.input<typeof createCmsDistributionRuleSchema>;

export type UpdateCmsDistributionRuleInput = z.input<typeof updateCmsDistributionRuleSchema>;

export type SubmitCmsSiteGroupPublishInput = z.input<typeof submitCmsSiteGroupPublishSchema>;

export type CreateCmsSiteInput = z.input<typeof createCmsSiteSchema>;

export type UpdateCmsSiteInput = z.input<typeof updateCmsSiteSchema>;
