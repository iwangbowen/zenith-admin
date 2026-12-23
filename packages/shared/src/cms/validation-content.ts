import { cmsBodyDocumentSchema } from './document';
import * as z from 'zod';
import { dateTimeStringSchema, partialForUpdate } from '../core/validation';
import { CMS_CHANNEL_DETAIL_PATH_RULES, CMS_CHANNEL_STATIC_MODES, CMS_FIELD_OPTION_SOURCES } from './constants';
import { CMS_LINK_FORMAT_MESSAGE, isValidCmsLink } from './link';
import { entityStatusSchema } from '../core/api-schemas';
import { CMS_FIELD_TYPES } from './constants';
import { cmsFieldConfigurationSchema } from './model-design';
import {
  cmsAssetUrlSchema,
  cmsDirectHrefSchema,
  cmsLinkUrlSchema,
  cmsSlugRegex,
  cmsStaticPathSchema,
} from './validation-shared';

export const previewCmsContentWorkflowSchema = z.object({
  siteId: z.number().int().positive(),
  channelId: z.number().int().positive(),
  title: z.string().max(255).optional(),
});

export const cmsModelFieldSchema = z
  .object({
    id: z.number().int().positive().optional(),
    name: z
      .string()
      .min(1, '字段标识不能为空')
      .max(50)
      .regex(/^[a-z][a-z0-9-]*$/, '字段标识须以小写字母开头，仅含小写字母/数字/中划线'),
    label: z.string().min(1, '字段名称不能为空').max(100),
    fieldType: z.enum(CMS_FIELD_TYPES).default('text'),
    configuration: cmsFieldConfigurationSchema.nullable().optional(),
    required: z.boolean().default(false),
    searchable: z.boolean().default(false),
    showInList: z.boolean().default(false),
    /** 是否在前台详情页「模型字段表」中展示 */
    showInDetail: z.boolean().default(false),
    /** 详情展示分组标题（如「文件信息」） */
    detailGroup: z.string().max(50).nullable().optional(),
    /** 详情展示排序（组内） */
    detailSort: z.number().int().default(0),
    placeholder: z.string().max(200).nullable().optional(),
    defaultValue: z.string().max(200_000).nullable().optional(),
    /** 选项来源：manual=手工 options；dict=引用系统字典 */
    optionSource: z.enum(CMS_FIELD_OPTION_SOURCES).default('manual'),
    dictCode: z.string().max(64).nullable().optional(),
    options: z
      .array(z.object({ label: z.string().max(100), value: z.string().max(100) }))
      .nullable()
      .optional(),
    sort: z.number().int().default(0),
  })
  .superRefine((value, ctx) => {
    // 引用字典却没填字典编码 = 该字段永远渲染成空下拉，属于配置错误，保存时即拦下
    if (value.optionSource === 'dict' && !value.dictCode?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['dictCode'], message: '选择「引用系统字典」时必须指定字典' });
    }
  });

export const createCmsModelSchema = z.object({
  /** 归属站点：null = 平台共享；非空 = 该站点专属（其他站点不可见/不可绑定） */
  ownerSiteId: z.number().int().positive().nullable().default(null),
  name: z.string().min(1, '模型名称不能为空').max(100),
  code: z.string().min(1, '模型标识不能为空').max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'),
  description: z.string().max(500).nullable().optional(),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().default(0),
  fields: z.array(cmsModelFieldSchema).default([]),
});

/** 归属站点创建后不可变更：避免把在用模型静默转移出其他站点的可见范围 */
export const updateCmsModelSchema = partialForUpdate(createCmsModelSchema).omit({ ownerSiteId: true });

export const createCmsChannelSchema = z.object({
  siteId: z.number().int().positive(),
  parentId: z.number().int().min(0).default(0),
  modelId: z.number().int().positive().nullable().optional(),
  name: z.string().min(1, '栏目名称不能为空').max(100),
  /** 栏目标识（站内唯一）：留空时服务端按 slug 自动生成 */
  code: z.string().max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线').optional(),
  /** URL 标识：留空时服务端按栏目名称自动生成 */
  slug: z
    .union([z.string().max(100).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'), z.literal('')])
    .optional(),
  type: z.enum(['list', 'page', 'link']).default('list'),
  linkUrl: cmsLinkUrlSchema.nullable().optional(),
  listTemplate: z.string().max(50).nullable().optional(),
  detailTemplate: z.string().max(50).nullable().optional(),
  /** 静态化模式：inherit = 跟随站点 */
  staticMode: z.enum(CMS_CHANNEL_STATIC_MODES).default('inherit'),
  /** 详情页静态产物目录归档策略 */
  detailPathRule: z.enum(CMS_CHANNEL_DETAIL_PATH_RULES).default('none'),
  pageSize: z.number().int().min(1).max(100).default(20),
  pageContent: z.string().nullable().optional(),
  seoTitle: z.string().max(255).nullable().optional(),
  seoKeywords: z.string().max(500).nullable().optional(),
  seoDescription: z.string().max(500).nullable().optional(),
  socialImageAlt: z.string().max(255).nullable().optional(),
  twitterCreator: z
    .string()
    .max(100)
    .regex(/^@?[A-Za-z0-9_]{1,50}$/, 'Twitter/X 作者账号格式无效')
    .nullable()
    .optional(),
  image: cmsAssetUrlSchema.nullable().optional(),
  visible: z.boolean().default(true),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().default(0),
  settings: z.record(z.string(), z.unknown()).default({}),
});

export const updateCmsChannelSchema = partialForUpdate(createCmsChannelSchema).omit({ siteId: true });

export const createCmsContentSchema = z.object({
  ownerId: z.number().int().positive().nullable().default(null),
  locale: z
    .string()
    .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)
    .max(35)
    .default('zh-CN'),
  translationOfId: z.number().int().positive().nullable().default(null),
  sourceRevisionId: z.number().int().positive().nullable().default(null),
  dueAt: dateTimeStringSchema.nullable().optional(),
  bodyDocument: cmsBodyDocumentSchema.nullable().optional(),
  modelId: z.number().int().positive().nullable().optional(),
  siteId: z.number().int().positive(),
  channelId: z.number().int().positive(),
  /** 内容形态（创建后不可变更）：article=图文 album=图集 media=音视频 link=外链 */
  contentType: z.enum(['article', 'album', 'media', 'link']).default('article'),
  /** 形态结构化数据：album.images / media.mediaType|mediaUrl|poster|duration */
  mediaData: z
    .object({
      images: z
        .array(
          z.object({
            url: cmsAssetUrlSchema.min(1),
            thumb: cmsAssetUrlSchema.nullable().optional(),
            caption: z.string().max(200).nullable().optional(),
          }),
        )
        .max(100)
        .optional(),
      mediaType: z.enum(['video', 'audio']).optional(),
      mediaUrl: cmsAssetUrlSchema.optional(),
      poster: cmsAssetUrlSchema.optional(),
      duration: z.string().max(20).optional(),
    })
    .default({}),
  /** 标题：工作稿阶段可为空（提审/发布时由编辑校验拦截），不再写入占位字面量 */
  title: z.string().max(255).default(''),
  /** 标题样式（加粗 / 颜色）；color 为 #rrggbb */
  titleStyle: z
    .object({
      bold: z.boolean().optional(),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, '颜色需为 #rrggbb 格式')
        .nullable()
        .optional(),
    })
    .default({}),
  subTitle: z.string().max(255).nullable().optional(),
  shortTitle: z.string().max(100).nullable().optional(),
  slug: z.string().max(255).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线').nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
  coverImage: cmsAssetUrlSchema.nullable().optional(),
  author: z.string().max(50).nullable().optional(),
  editor: z.string().max(50).nullable().optional(),
  source: z.string().max(100).nullable().optional(),
  sourceUrl: cmsLinkUrlSchema.nullable().optional(),
  isOriginal: z.boolean().default(false),
  body: z.string().nullable().optional(),
  /** 正文附件列表（前台详情页可下载） */
  attachments: z
    .array(
      z.object({
        name: z.string().trim().min(1, '附件名称不能为空').max(200),
        url: cmsAssetUrlSchema.trim().min(1, '附件地址不能为空'),
        size: z.number().int().min(0).default(0),
        ext: z.string().trim().max(20).default(''),
        sort: z.number().int().default(0),
      }),
    )
    .max(50, '附件最多 50 个')
    .default([]),
  extend: z.record(z.string(), z.unknown()).default({}),
  externalLink: z.string().max(500).refine(isValidCmsLink, CMS_LINK_FORMAT_MESSAGE).nullable().optional(),
  /** 详情模板覆盖（主题变体模板名；空 = 跟随栏目/站点默认） */
  detailTemplate: z.string().max(50).nullable().optional(),
  /** 自定义静态化相对路径（站内唯一）；空 = 按 slug/id 生成 */
  staticPath: cmsStaticPathSchema,
  isTop: z.boolean().default(false),
  /** 置顶权重（数值越大越靠前，isTop=true 时生效） */
  topWeight: z.number().int().min(0).max(9999).default(0),
  /** 置顶到期时间（到期自动取消置顶；空 = 永久置顶） */
  topExpireAt: z.string().nullable().optional(),
  isRecommend: z.boolean().default(false),
  isHot: z.boolean().default(false),
  scheduledAt: z.string().nullable().optional(),
  /** 过期自动下线时间（空 = 永不过期） */
  expireAt: z.string().nullable().optional(),
  sort: z.number().int().default(0),
  seoTitle: z.string().max(255).nullable().optional(),
  seoKeywords: z.string().max(500).nullable().optional(),
  seoDescription: z.string().max(500).nullable().optional(),
  socialImageAlt: z.string().max(255).nullable().optional(),
  twitterCreator: z.string().max(100).nullable().optional(),
  tagIds: z.array(z.number().int().positive()).default([]),
  /** 副栏目 id 列表（一文多栏目；不含主栏目） */
  extraChannelIds: z.array(z.number().int().positive()).default([]),
  /** 相关文章 id 列表（手动关联） */
  relatedIds: z.array(z.number().int().positive()).default([]),
});

export const updateCmsContentSchema = partialForUpdate(createCmsContentSchema)
  .omit({ siteId: true, contentType: true })
  .extend({
    /** Only an explicit asset re-selection adopts its latest binary version. */
    refreshResourceIds: z.array(z.number().int().positive()).max(200).optional(),
    saveMode: z.enum(['manual', 'autosave']).optional(),
    /** 工作稿 CAS 必填；省略或陈旧版本均拒绝写入。 */
    expectedVersion: z.number().int().positive(),
  });

export const lockCmsContentSchema = z.object({
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().min(1, '请输入锁定原因').max(500),
});

/** 批量状态流转（提审/发布/驳回/下线）；驳回必须携带原因 */
export const batchCmsContentStatusSchema = z
  .object({
    expectedVersions: z.record(z.string(), z.number().int().positive()),
    ids: z.array(z.number().int().positive()).min(1, '请选择内容').max(100, '单次最多操作 100 条'),
    action: z.enum(['submit', 'publish', 'reject', 'offline']),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === 'reject' && !value.reason?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: '批量驳回必须填写原因' });
    }
  });

export type BatchCmsContentStatusInput = z.input<typeof batchCmsContentStatusSchema>;

export const createCmsTagSchema = z.object({
  siteId: z.number().int().positive(),
  name: z.string().min(1, '标签名称不能为空').max(50),
  /** URL 标识：留空时服务端按名称自动生成 */
  slug: z
    .union([z.string().max(100).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'), z.literal('')])
    .optional(),
  groupName: z.string().max(50).nullable().optional(),
  vocabularyId: z.int().positive().nullable().optional(),
  parentId: z.int().positive().nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  localeLabels: z.record(z.string().max(35), z.string().min(1).max(100)).default({}),
});

export const updateCmsTagSchema = partialForUpdate(createCmsTagSchema).omit({ siteId: true });

export const createCmsFriendLinkGroupSchema = z.object({
  siteId: z.number().int().positive(),
  name: z.string().min(1, '分组名称不能为空').max(100),
  code: z.string().min(1, '分组标识不能为空').max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().default(0),
  remark: z.string().max(500).nullable().optional(),
});

export const updateCmsFriendLinkGroupSchema = partialForUpdate(createCmsFriendLinkGroupSchema).omit({ siteId: true });

export const createCmsFriendLinkSchema = z.object({
  siteId: z.number().int().positive(),
  groupId: z.number().int().positive().nullable().optional(),
  name: z.string().min(1, '链接名称不能为空').max(100),
  url: cmsDirectHrefSchema.min(1, '链接地址不能为空'),
  logo: cmsAssetUrlSchema.nullable().optional(),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().default(0),
  remark: z.string().max(500).nullable().optional(),
});

export const updateCmsFriendLinkSchema = partialForUpdate(createCmsFriendLinkSchema).omit({ siteId: true });

export type CmsModelFieldInput = z.input<typeof cmsModelFieldSchema>;

export type CreateCmsModelInput = z.input<typeof createCmsModelSchema>;

export type UpdateCmsModelInput = z.input<typeof updateCmsModelSchema>;

export type CreateCmsChannelInput = z.input<typeof createCmsChannelSchema>;

export type UpdateCmsChannelInput = z.input<typeof updateCmsChannelSchema>;

export type CreateCmsContentInput = z.input<typeof createCmsContentSchema>;

export type UpdateCmsContentInput = z.input<typeof updateCmsContentSchema>;

export type CreateCmsTagInput = z.input<typeof createCmsTagSchema>;

export type UpdateCmsTagInput = z.input<typeof updateCmsTagSchema>;

export type CreateCmsFriendLinkGroupInput = z.input<typeof createCmsFriendLinkGroupSchema>;

export type UpdateCmsFriendLinkGroupInput = z.input<typeof updateCmsFriendLinkGroupSchema>;

export type CreateCmsFriendLinkInput = z.input<typeof createCmsFriendLinkSchema>;

export type UpdateCmsFriendLinkInput = z.input<typeof updateCmsFriendLinkSchema>;
