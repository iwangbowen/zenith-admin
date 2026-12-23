import { cmsPageImageOptionsSchema } from './page-image';
import {
  cmsPagePresetParameterSchema,
  cmsPagePresetSourceSchema,
  cmsPagePresetValuesSchema,
  validateCmsPagePresetDefinition,
} from './page-presets';
import * as z from 'zod';
import { cmsAttributionContextSchema } from './operations-validation';
import { partialForUpdate } from '../core/validation';
import { DATE_TIME_PATTERN } from '../core/constants';
import {
  CMS_WIDGET_REF_OWNER_TYPES,
  CMS_WIDGET_RENDERER_KEYS,
  CMS_WIDGET_SOURCE_TYPES,
  CMS_WIDGET_TYPES,
} from './constants';
import { CMS_LINK_FORMAT_MESSAGE, isValidCmsAssetUrl, isValidCmsLink } from './link';
import { entityStatusSchema } from '../core/api-schemas';
import { CMS_PAGE_BLOCK_AUDIENCES } from './constants';
import {
  CMS_PAGE_RESERVED_PATH_PREFIXES,
  cmsAssetUrlSchema,
  cmsLinkUrlSchema,
  cmsSlugRegex,
} from './validation-shared';

// ─── CMS Stage 4：页面区块 ACL 与公开展示条件 ────────────────────────────────
export const cmsPageBlockDisplayConditionSchema = z
  .object({
    audience: z.enum(CMS_PAGE_BLOCK_AUDIENCES).default('always'),
    startAt: z.string().nullable().optional(),
    endAt: z.string().nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.startAt && value.endAt && value.startAt > value.endAt) {
      ctx.addIssue({ code: 'custom', path: ['endAt'], message: '展示结束时间不能早于开始时间' });
    }
  });

export const cmsPageBlockSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(100),
    type: z.enum(['hero', 'richtext', 'image', 'content-list', 'columns', 'widget-ref']),
    props: z.record(z.string(), z.unknown()),
    displayCondition: cmsPageBlockDisplayConditionSchema.optional(),
    presetSource: cmsPagePresetSourceSchema.optional(),
  })
  .superRefine((block, ctx) => {
    if (
      block.type === 'content-list' &&
      block.props.collectionId != null &&
      (!Number.isSafeInteger(block.props.collectionId) || Number(block.props.collectionId) <= 0)
    )
      ctx.addIssue({ code: 'custom', path: ['props', 'collectionId'], message: '请选择有效的内容集合' });
    if (block.type === 'hero' || block.type === 'image') {
      const imageOptions = cmsPageImageOptionsSchema.safeParse(block.props);
      if (!imageOptions.success)
        for (const issue of imageOptions.error.issues)
          ctx.addIssue({ code: 'custom', path: ['props', ...issue.path], message: issue.message });
    }
    // Keep the block payload extensible, but every conventionally URL-bearing
    // property must still pass the shared policy before it can reach SSR HTML.
    const inspect = (value: unknown, path: (string | number)[]) => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        value.forEach((item, index) => inspect(item, [...path, index]));
        return;
      }
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = [...path, key];
        if (
          typeof nested === 'string' &&
          /(?:url|src|image)$/i.test(key) &&
          nested.trim() !== '' &&
          !(/(?:src|image|poster|logo|icon)$/i.test(key)
            ? isValidCmsAssetUrl(nested.trim())
            : isValidCmsLink(nested.trim()))
        ) {
          ctx.addIssue({ code: 'custom', path: nextPath, message: CMS_LINK_FORMAT_MESSAGE });
        } else {
          inspect(nested, nextPath);
        }
      }
    };
    inspect(block.props, ['props']);
  });

/**
 * 搭建页自定义访问路径。
 *
 * 归一为「无前后斜杠、无 /index.html 后缀」的形态存库，让 URL 生成、静态产物路径与前台
 * 路由查表三处用同一个 key，避免 `about` / `about/` / `about/index.html` 三写不一致。
 * 保留段在此拦掉，站点内唯一与栏目冲突由 service 层查库校验。
 */
export const cmsPagePathSchema = z
  .string()
  .trim()
  .max(200)
  .transform((raw) => {
    const cleaned = raw.replace(/^\/+|\/+$/g, '').replace(/\/index\.html$/i, '');
    return cleaned === '' ? null : cleaned;
  })
  .refine((v) => v === null || /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*(?:\.html)?$/.test(v), {
    message: '访问路径仅支持小写字母、数字、中划线与斜杠分段，可选 .html 结尾',
  })
  .refine((v) => v === null || !CMS_PAGE_RESERVED_PATH_PREFIXES.includes(v.split('/')[0] as never), {
    message: '访问路径首段为系统保留字，请更换',
  })
  .refine((v) => v !== 'index.html', { message: '访问路径不能是 index.html（会覆盖站点首页）' })
  .nullish();

export const createCmsPageSchema = z.object({
  siteId: z.number().int().positive(),
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().min(1).max(100).regex(cmsSlugRegex, 'slug 仅允许小写字母、数字、中划线'),
  path: cmsPagePathSchema,
  isHome: z.boolean().default(false),
  blocks: z.array(cmsPageBlockSchema).max(50).default([]),
  seoTitle: z.string().max(255).nullish(),
  seoKeywords: z.string().max(500).nullish(),
  seoDescription: z.string().max(500).nullish(),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(200).nullish(),
});

export const updateCmsPageSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  slug: z.string().trim().min(1).max(100).regex(cmsSlugRegex, 'slug 仅允许小写字母、数字、中划线').optional(),
  path: cmsPagePathSchema,
  isHome: z.boolean().optional(),
  blocks: z.array(cmsPageBlockSchema).max(50).optional(),
  seoTitle: z.string().max(255).nullish(),
  seoKeywords: z.string().max(500).nullish(),
  seoDescription: z.string().max(500).nullish(),
  status: entityStatusSchema.optional(),
  remark: z.string().max(200).nullish(),
});

export const setCmsPageBlockAclSchema = z.object({
  blockIds: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  grants: z
    .array(
      z.strictObject({
        subjectType: z.enum(['user', 'role']),
        subjectId: z.number().int().positive(),
      }),
    )
    .max(200),
});

// ─── CMS 页面部件 ─────────────────────────────────────────────────────────────
export const cmsWidgetItemSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(100),
    sourceType: z.enum(CMS_WIDGET_SOURCE_TYPES),
    sourceId: z.number().int().positive().nullable().optional(),
    title: z.string().trim().max(255).nullable().optional(),
    summary: z.string().trim().max(1000).nullable().optional(),
    url: cmsLinkUrlSchema.trim().nullable().optional(),
    image: cmsAssetUrlSchema.trim().nullable().optional(),
    displayDate: z.string().regex(DATE_TIME_PATTERN, '时间格式应为 YYYY-MM-DD HH:mm:ss').nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.sourceType === 'manual') {
      if (value.sourceId != null) {
        ctx.addIssue({ code: 'custom', path: ['sourceId'], message: '手工条目不能指定来源 ID' });
      }
      if (!value.title?.trim()) {
        ctx.addIssue({ code: 'custom', path: ['title'], message: '手工条目标题不能为空' });
      }
    } else if (!value.sourceId) {
      ctx.addIssue({ code: 'custom', path: ['sourceId'], message: '内容或栏目条目必须指定来源 ID' });
    }
  });

export const cmsWidgetDataSchema = z
  .strictObject({
    items: z.array(cmsWidgetItemSchema).max(100),
  })
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    value.items.forEach((item, index) => {
      if (ids.has(item.id)) {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'id'], message: '页面部件条目 id 不能重复' });
      }
      ids.add(item.id);
    });
  });

const cmsWidgetEditableSchema = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1).max(100).regex(cmsSlugRegex, '编码仅允许小写字母、数字、中划线'),
  draftData: cmsWidgetDataSchema,
  defaultRendererKey: z.enum(CMS_WIDGET_RENDERER_KEYS),
  remark: z.string().trim().max(200).nullable().optional(),
});

export const createCmsWidgetSchema = cmsWidgetEditableSchema.extend({
  siteId: z.number().int().positive(),
  type: z.enum(CMS_WIDGET_TYPES).default('manual-list'),
  draftData: cmsWidgetDataSchema.default({ items: [] }),
  defaultRendererKey: z.enum(CMS_WIDGET_RENDERER_KEYS).default('list-sidebar'),
});

export const updateCmsWidgetSchema = z.strictObject({
  ...partialForUpdate(cmsWidgetEditableSchema.omit({ code: true })).shape,
  expectedRevision: z.number().int().positive(),
});

export const batchCmsWidgetSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  action: z.enum(['publish', 'offline', 'delete']),
});

export const cmsWidgetRefOwnerTypeSchema = z.enum(CMS_WIDGET_REF_OWNER_TYPES);

export const submitCmsCommentSchema = z.object({
  contentId: z.coerce.number().int().positive(),
  nickname: z.string().min(1, '昵称不能为空').max(50),
  content: z.string().min(1, '评论内容不能为空').max(1000),
  /** 回复的父评论 id（0/缺省 = 顶级评论） */
  parentId: z.coerce.number().int().min(0).optional(),
  /** 蜜罐字段：正常用户不可见不填写，机器人填写即拒绝 */
  website: z.string().max(0, '提交被拒绝').optional(),
  attribution: cmsAttributionContextSchema.optional(),
});

export type CmsPageBlockInput = z.input<typeof cmsPageBlockSchema>;

export type CreateCmsPageInput = z.input<typeof createCmsPageSchema>;

export type UpdateCmsPageInput = z.input<typeof updateCmsPageSchema>;

export type SetCmsPageBlockAclInput = z.input<typeof setCmsPageBlockAclSchema>;

export type CmsWidgetItemInput = z.input<typeof cmsWidgetItemSchema>;

export type CmsWidgetDataInput = z.input<typeof cmsWidgetDataSchema>;

export type CreateCmsWidgetInput = z.input<typeof createCmsWidgetSchema>;

export type UpdateCmsWidgetInput = z.input<typeof updateCmsWidgetSchema>;

export type BatchCmsWidgetInput = z.input<typeof batchCmsWidgetSchema>;

export type SubmitCmsCommentInput = z.input<typeof submitCmsCommentSchema>;

// Site-owned page compositions: append-only versions, explicit snapshot instantiation.
const cmsPagePresetDefinitionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullish(),
  blocks: z.array(cmsPageBlockSchema).min(1).max(50),
  parameters: z.array(cmsPagePresetParameterSchema).max(50),
});

const validatePresetDefinition = (value: z.output<typeof cmsPagePresetDefinitionSchema>, ctx: z.RefinementCtx) => {
  try {
    validateCmsPagePresetDefinition(value.blocks, value.parameters);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : '组合参数无效' });
  }
};

export const createCmsPagePresetSchema = cmsPagePresetDefinitionSchema
  .extend({
    siteId: z.number().int().positive(),
    parameters: z.array(cmsPagePresetParameterSchema).max(50).default([]),
  })
  .superRefine(validatePresetDefinition);

export const saveCmsPagePresetVersionSchema = cmsPagePresetDefinitionSchema
  .extend({
    expectedVersion: z.number().int().positive(),
    note: z.string().trim().max(500).nullish(),
  })
  .superRefine(validatePresetDefinition);

export const copyCmsPagePresetSchema = z.object({ name: z.string().trim().min(1).max(100) });

export const instantiateCmsPagePresetSchema = z.object({
  version: z.number().int().positive(),
  values: cmsPagePresetValuesSchema.default({}),
});
