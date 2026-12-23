import * as z from 'zod';
import { partialForUpdate } from '../core/validation';
import { CMS_LINK_FORMAT_MESSAGE, isValidCmsAssetUrl, isValidCmsLink } from './link';
import { entityStatusSchema } from '../core/api-schemas';
import { moveCmsResourcesSchema } from './validation-resources';

// ─── 站点级操作入参 ────────────────────────────────────────────────────────────
/** 只携带站点 ID 的操作请求体（全站静态化 / 死链检测 / 清空热词 / 重建素材引用索引） */
export const cmsSiteIdBodySchema = z.object({
  siteId: z.number().int().positive(),
});

export type CmsSiteIdBodyInput = z.input<typeof cmsSiteIdBodySchema>;

/** 站点 / 栏目授权用户全量赋值 */
export const setCmsAuthorizedUsersSchema = z.object({
  userIds: z.array(z.number().int().positive()),
});

export type SetCmsAuthorizedUsersInput = z.input<typeof setCmsAuthorizedUsersSchema>;

/** 站点导出包（站点导出操作的产物）原样回传导入 */
export const cmsSiteImportPackageSchema = z
  .looseObject({})
  .meta({ description: '站点导出包 JSON（GET /api/cms/sites/{id}/export 的产物）' });

export type CmsSiteImportPackageInput = z.input<typeof cmsSiteImportPackageSchema>;

/** 按 clientId upsert 开放应用对站点的写入授权 */
export const saveCmsOpenAppGrantSchema = z.object({
  clientId: z.string().min(1).max(64).meta({ description: '开放应用 AppKey' }),
  channelIds: z.array(z.number().int().positive()).default([]).meta({ description: '空数组 = 该站点全部栏目' }),
  canPublish: z
    .boolean()
    .default(false)
    .meta({ description: '允许直接发布；还需应用持有 cms:publish 且站点开启「允许开放 API 直接发布」' }),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(200).nullable().optional(),
});

export type SaveCmsOpenAppGrantInput = z.input<typeof saveCmsOpenAppGrantSchema>;

// ─── 栏目运维入参 ──────────────────────────────────────────────────────────────
export const mergeCmsChannelsSchema = z.object({
  sourceIds: z.array(z.number().int().positive()).min(1, '请选择来源栏目'),
  targetId: z.number().int().positive(),
});

export type MergeCmsChannelsInput = z.input<typeof mergeCmsChannelsSchema>;

export const batchCreateCmsChannelsSchema = z.object({
  siteId: z.number().int().positive(),
  parentId: z.number().int().min(0).default(0),
  names: z.array(z.string().min(1).max(160)).min(1, '请输入栏目名称').max(50, '单次最多创建 50 个栏目'),
  /** slug 生成策略：initials=首字母缩写（政务公开→zwgk）；pinyin=逐字全拼 */
  slugStrategy: z.enum(['initials', 'pinyin']).default('initials'),
});

export type BatchCreateCmsChannelsInput = z.input<typeof batchCreateCmsChannelsSchema>;

// ─── 内容操作入参 ──────────────────────────────────────────────────────────────
export const rejectCmsContentSchema = z.object({
  expectedVersion: z.number().int().positive(),
  reason: z.string().min(1, '驳回原因不能为空').max(500),
});

export type RejectCmsContentInput = z.input<typeof rejectCmsContentSchema>;

export const batchMoveCmsContentsSchema = z.object({
  expectedVersions: z.record(z.string(), z.number().int().positive()),
  ids: z.array(z.number().int()).min(1),
  channelId: z.number().int().positive(),
});

export type BatchMoveCmsContentsInput = z.input<typeof batchMoveCmsContentsSchema>;

export const batchCmsContentFlagsSchema = z.object({
  expectedVersions: z.record(z.string(), z.number().int().positive()),
  ids: z.array(z.number().int()).min(1),
  isTop: z.boolean().optional(),
  isRecommend: z.boolean().optional(),
  isHot: z.boolean().optional(),
  isOriginal: z.boolean().optional(),
});

export type BatchCmsContentFlagsInput = z.input<typeof batchCmsContentFlagsSchema>;

export const batchTagCmsContentsSchema = z.object({
  expectedVersions: z.record(z.string(), z.number().int().positive()),
  ids: z.array(z.number().int()).min(1),
  tagIds: z.array(z.number().int()).min(1),
});

export type BatchTagCmsContentsInput = z.input<typeof batchTagCmsContentsSchema>;

export const duplicateCmsContentSchema = z.object({
  /** 目标栏目（同站点）；留空复制到原栏目 */
  targetChannelId: z.number().int().positive().optional(),
});

export type DuplicateCmsContentInput = z.input<typeof duplicateCmsContentSchema>;

export const distributeCmsContentsSchema = z.object({
  ids: z.array(z.number().int()).min(1),
  targetSiteId: z.number().int().positive(),
  targetChannelId: z.number().int().positive(),
});

export type DistributeCmsContentsInput = z.input<typeof distributeCmsContentsSchema>;

export const checkCmsTextSchema = z.object({
  text: z.string().max(200_000, '检查文本过长'),
});

export type CheckCmsTextInput = z.input<typeof checkCmsTextSchema>;

// ─── 检索 / SEO 入参 ──────────────────────────────────────────────────────────
export const reindexCmsSearchSchema = z.object({
  siteId: z.number().int().positive().nullable().optional(),
});

export type ReindexCmsSearchInput = z.input<typeof reindexCmsSearchSchema>;

export const batchDeleteCmsSearchWordsSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(1000),
});

export type BatchDeleteCmsSearchWordsInput = z.input<typeof batchDeleteCmsSearchWordsSchema>;

export const pushCmsUrlsSchema = z.object({
  siteId: z.number().int().positive(),
  urls: z.array(z.string().min(1).max(500)).min(1, '至少填写一个 URL').max(2000),
  engines: z.array(z.enum(['baidu', 'indexnow'])).optional(),
});

export type PushCmsUrlsInput = z.input<typeof pushCmsUrlsSchema>;

// ─── 素材治理入参 ──────────────────────────────────────────────────────────────
export const cmsResourceGovernanceSchema = z.object({
  siteId: z.number().int().positive(),
  operation: z.enum(['scan', 'cleanup']),
  dryRun: z.boolean().default(true),
});

export type CmsResourceGovernanceInput = z.input<typeof cmsResourceGovernanceSchema>;

/** 批量移动素材（任务中心执行）；siteId 用于访问校验 */
export const submitMoveCmsResourcesSchema = moveCmsResourcesSchema.extend({
  siteId: z.number().int().positive(),
});

export type SubmitMoveCmsResourcesInput = z.input<typeof submitMoveCmsResourcesSchema>;

// ─── 互动问卷入参 ──────────────────────────────────────────────────────────────
export const setCmsInteractionStatusSchema = z.object({
  status: z.enum(['draft', 'published', 'closed']),
});

export type SetCmsInteractionStatusInput = z.input<typeof setCmsInteractionStatusSchema>;

// ─── 会员投稿入参 ──────────────────────────────────────────────────────────────
export const createCmsContributionSchema = z.object({
  siteId: z.number().int().positive(),
  channelId: z.number().int().positive(),
  title: z.string().min(1, '请输入标题').max(255),
  summary: z.string().max(500).optional(),
  body: z.string().min(1, '请输入正文').max(50000),
});

export type CreateCmsContributionInput = z.input<typeof createCmsContributionSchema>;

/** 修改投稿：站点随原稿不可变更 */
export const updateCmsContributionSchema = createCmsContributionSchema
  .omit({ siteId: true })
  .extend({ expectedVersion: z.number().int().positive() });

export type UpdateCmsContributionInput = z.input<typeof updateCmsContributionSchema>;

// ─── 前台广告事件令牌入参 ──────────────────────────────────────────────────────
export const issueCmsAdEventTokensSchema = z.object({
  ads: z
    .array(
      z.object({
        adId: z.number().int().positive(),
        renderProof: z.string().max(4096).meta({ description: '页面渲染时随广告下发的签名凭证' }),
      }),
    )
    .max(50)
    .default([]),
});

export type IssueCmsAdEventTokensInput = z.input<typeof issueCmsAdEventTokensSchema>;

// ─── Headless 开放 API 写入入参 ───────────────────────────────────────────────
const openCmsLinkSchema = z.string().max(500).refine(isValidCmsLink, CMS_LINK_FORMAT_MESSAGE).nullable().optional();

const openCmsAssetSchema = z
  .string()
  .trim()
  .max(500)
  .refine(isValidCmsAssetUrl, CMS_LINK_FORMAT_MESSAGE)
  .nullable()
  .optional();

export const openCmsContentWriteSchema = z
  .object({
    channel: z.string().min(1).max(50).meta({ description: '目标栏目标识（须在应用授权的栏目白名单内）' }),
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255).nullable().optional(),
    shortTitle: z.string().max(100).nullable().optional(),
    slug: z.string().max(255).nullable().optional(),
    summary: z.string().max(2000).nullable().optional(),
    coverImage: openCmsAssetSchema,
    author: z.string().max(50).nullable().optional(),
    editor: z.string().max(50).nullable().optional(),
    source: z.string().max(100).nullable().optional(),
    sourceUrl: openCmsLinkSchema,
    body: z.string().nullable().optional(),
    extend: z.record(z.string(), z.unknown()).optional(),
    externalLink: openCmsLinkSchema,
    seoTitle: z.string().max(255).nullable().optional(),
    seoKeywords: z.string().max(500).nullable().optional(),
    seoDescription: z.string().max(500).nullable().optional(),
    publish: z
      .boolean()
      .optional()
      .meta({ description: '直接发布；需 cms:publish scope + 授权行 canPublish + 站点开关三者同时成立' }),
  })
  .meta({ id: 'CmsOpenContentWrite' });

export type OpenCmsContentWriteInput = z.input<typeof openCmsContentWriteSchema>;

/** 更新不接受 publish：状态流转必须走显式的 /publish 端点 */
export const openCmsContentUpdateSchema = partialForUpdate(openCmsContentWriteSchema.omit({ publish: true })).extend({
  expectedVersion: z.number().int().positive().meta({ description: '必填工作稿版本；与当前 version 不一致返回 409' }),
});

export type OpenCmsContentUpdateInput = z.input<typeof openCmsContentUpdateSchema>;
