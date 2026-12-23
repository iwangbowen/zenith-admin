import {
  pgTable,
  varchar,
  integer,
  boolean,
  primaryKey,
  text,
  jsonb,
  uniqueIndex,
  index,
  customType,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestampColumns, idColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns, users, departments } from './core';
import { members } from './member';
import type { CmsContentAttachment, CmsTitleStyle, CmsFrozenMedia } from '@zenith/shared/cms';
import { cmsContentStatusEnum, cmsContentTypeEnum } from './cms-enums';
import { cmsModels, cmsSites } from './cms-site-models';
import { cmsChannels, cmsDistributionRules } from './cms-channels';

/** PostgreSQL tsvector 列（drizzle 无内置类型），存全文检索向量 */
const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

// ─── CMS 内容（全站统一表 + JSONB 扩展字段 + tsvector 检索向量）─────────────────
export const cmsContents = pgTable(
  'cms_contents',
  {
    id: idColumn(),
    modelVersionId: integer(),
    ownerId: integer().references(() => users.id, { onDelete: 'set null' }),
    locale: varchar({ length: 35 }).notNull().default('zh-CN'),
    translationOfId: integer().references((): AnyPgColumn => cmsContents.id, { onDelete: 'restrict' }),
    sourceRevisionId: integer(),
    dueAt: timestamptz(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    channelId: integer()
      .notNull()
      .references(() => cmsChannels.id, { onDelete: 'restrict' }),
    modelId: integer().references(() => cmsModels.id, { onDelete: 'set null' }),
    /** 内容形态（P2 多形态内容类型；创建后不可变更） */
    contentType: cmsContentTypeEnum().notNull().default('article'),
    /** 形态结构化数据：album={images:[{url,thumb?,caption?}]} media={mediaType,mediaUrl,poster?,duration?} */
    mediaData: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Media derivatives frozen with the public content revision. */
    media: jsonb().$type<Record<string, CmsFrozenMedia>>().notNull().default({}),
    title: varchar({ length: 255 }).notNull(),
    /** 标题样式（加粗 / 颜色），空对象 = 主题默认 */
    titleStyle: jsonb().$type<CmsTitleStyle>().notNull().default({}),
    /** 副标题（P1 内容字段增强） */
    subTitle: varchar({ length: 255 }),
    /** 短标题（列表窄位展示） */
    shortTitle: varchar({ length: 100 }),
    /** 自定义 URL 名（可空，默认用 id 生成 URL） */
    slug: varchar({ length: 255 }),
    summary: text(),
    coverImage: varchar({ length: 500 }),
    author: varchar({ length: 50 }),
    editor: varchar({ length: 50 }),
    source: varchar({ length: 100 }),
    sourceUrl: varchar({ length: 500 }),
    isOriginal: boolean().notNull().default(false),
    body: text(),
    /**
     * 正文纯文本导语（数据库生成列，随 body 自动维护，PG 仅在 body 变更时重算）。
     * 列表 / 搜索结果 / RSS 在 summary 为空时用它兜底，任何列表读路径都不再需要解压 body：
     * 去标签 → 还原常见实体 → 去正文分页标记 → 折叠空白 → 截取前 400 字符。
     */
    excerpt: text().generatedAlwaysAs(
      sql`left(btrim(regexp_replace(replace(replace(replace(replace(replace(replace(replace(regexp_replace(coalesce(body, ''), '<[^>]+>', ' ', 'g'), '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&amp;', '&'), '[分页]', ' '), '\\s+', ' ', 'g')), 400)`,
    ),
    /** 正文附件列表（前台详情页可下载；非空时 hasAttachment 自动置位） */
    attachments: jsonb().$type<CmsContentAttachment[]>().notNull().default([]),
    /** 模型自定义字段值（key = cms_model_fields.name） */
    extend: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** 外链型内容：点击直接跳转 */
    externalLink: varchar({ length: 500 }),
    /** 详情模板覆盖（主题变体模板名；null = 跟随栏目/站点默认） */
    detailTemplate: varchar({ length: 50 }),
    /** 自定义静态化相对路径（如 news/2026/hello.html）；空 = 按 slug/id 生成 */
    staticPath: varchar({ length: 255 }),
    isTop: boolean().notNull().default(false),
    /** 置顶权重（数值越大越靠前，isTop=true 时生效） */
    topWeight: integer().notNull().default(0),
    /** 置顶到期时间（到期由周期任务自动取消置顶；空 = 永久置顶） */
    topExpireAt: timestamptz(),
    isRecommend: boolean().notNull().default(false),
    isHot: boolean().notNull().default(false),
    /** 内容属性自动标记（保存时按正文/形态数据/封面自动检测，列表展示图标） */
    hasImage: boolean().notNull().default(false),
    hasVideo: boolean().notNull().default(false),
    hasAttachment: boolean().notNull().default(false),
    status: cmsContentStatusEnum().notNull().default('draft'),
    rejectReason: varchar({ length: 500 }),
    publishedAt: timestamptz(),
    /** 定时发布时间（P2 调度使用，先建列） */
    scheduledAt: timestamptz(),
    /** 过期自动下线时间（到期由周期任务下线，空 = 永不过期） */
    expireAt: timestamptz(),
    viewCount: integer().notNull().default(0),
    /** 会员点赞数（cms_content_likes 冗余计数，原子回写） */
    likeCount: integer().notNull().default(0),
    /** 会员收藏数（cms_content_favorites 冗余计数，原子回写） */
    favoriteCount: integer().notNull().default(0),
    /** 乐观锁版本号（每次更新 +1；更新携带 expectedVersion 不一致时拒绝，防并发编辑覆盖） */
    version: integer().notNull().default(1),
    sort: sortColumn(),
    // 内容级 SEO（覆盖栏目/站点默认）
    seoTitle: varchar({ length: 255 }),
    seoKeywords: varchar({ length: 500 }),
    seoDescription: varchar({ length: 500 }),
    /** Social SEO 图片替代文本与 Twitter 作者账号 */
    socialImageAlt: varchar({ length: 255 }),
    twitterCreator: varchar({ length: 100 }),
    /** 全文检索向量（应用层 jieba 分词后写入，'simple' parser + setweight A/B/C） */
    searchVector: tsvector('search_vector'),
    /** 回收站：非空表示已进回收站 */
    deletedAt: timestamptz(),
    /** 归档：非空表示已归档（前台详情保留，不参与列表聚合；仅已发布/已下线内容可归档） */
    archivedAt: timestamptz(),
    /** 映射来源内容 id：非空表示本内容为“映射”（正文/扩展字段共享来源内容，禁止独立编辑） */
    mappingSourceId: integer().references((): AnyPgColumn => cmsContents.id, { onDelete: 'set null' }),
    /** 规则物化来源，用于同步幂等和冲突处理；规则删除后保留内容并清空规则引用。 */
    distributionRuleId: integer().references(() => cmsDistributionRules.id, { onDelete: 'set null' }),
    distributionSourceId: integer().references((): AnyPgColumn => cmsContents.id, { onDelete: 'set null' }),
    distributionSourceVersion: integer(),
    /** 会员投稿：非空表示由前台会员提交（P3 会员投稿） */
    memberId: integer().references(() => members.id, { onDelete: 'set null' }),
    /** 部门归属（P5 部门数据权限：创建时快照创建人部门；投稿/导入为 null） */
    deptId: integer().references(() => departments.id, { onDelete: 'set null' }),
    /** 管理员持久化合规锁（与 Redis 120s 编辑协作锁、version 乐观锁相互独立） */
    lockedAt: timestamptz(),
    lockedBy: integer().references(() => users.id, { onDelete: 'set null' }),
    lockReason: varchar({ length: 500 }),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_contents_channel_idx').on(t.channelId),
    index('cms_contents_site_channel_idx').on(t.siteId, t.channelId),
    // 公开可见内容的时间序部分索引：首页最新 / 推荐、RSS、标签页、Open API 默认排序走站点版；
    // 上下篇、栏目 RSS、栏目区块走栏目版。expire_at > now() 非 immutable 不能进谓词，留给扫描过滤。
    index('cms_contents_public_site_recent_idx')
      .on(t.siteId, t.publishedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.status} = 'published' and ${t.deletedAt} is null and ${t.archivedAt} is null`),
    index('cms_contents_public_channel_recent_idx')
      .on(t.channelId, t.publishedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.status} = 'published' and ${t.deletedAt} is null and ${t.archivedAt} is null`),
    index('cms_contents_search_idx').using('gin', t.searchVector),
    // 标题模糊检索(pg_trgm 扩展由迁移基线 0000 顶部创建)
    index('cms_contents_title_trgm_idx').using('gin', t.title.op('gin_trgm_ops')),
    index('cms_contents_member_idx').on(t.memberId),
    index('cms_contents_mapping_source_idx').on(t.mappingSourceId),
    index('cms_contents_distribution_source_idx').on(t.distributionRuleId, t.distributionSourceId),
    index('cms_contents_locked_at_idx').on(t.lockedAt),
    // Headless 增量同步的 keyset 游标（按 updated_at 递增拉变更集）
    index('cms_contents_sync_idx').on(t.siteId, t.updatedAt, t.id),
    uniqueIndex('cms_contents_distribution_materialization_uq')
      .on(t.distributionRuleId, t.distributionSourceId)
      .where(
        sql`${t.distributionRuleId} is not null and ${t.distributionSourceId} is not null and ${t.deletedAt} is null`,
      ),
    uniqueIndex('cms_contents_site_slug_uq')
      .on(t.siteId, t.slug)
      .where(sql`${t.slug} is not null and ${t.deletedAt} is null`),
    uniqueIndex('cms_contents_site_static_path_uq')
      .on(t.siteId, t.staticPath)
      .where(sql`${t.staticPath} is not null and ${t.deletedAt} is null`),
  ],
);

export type CmsContentRow = typeof cmsContents.$inferSelect;

export type NewCmsContent = typeof cmsContents.$inferInsert;

// ─── CMS 内容操作日志（内容级时间线：创建/发布/驳回/归档等；随内容级联删除）────────
export const cmsContentOpLogs = pgTable(
  'cms_content_op_logs',
  {
    id: idColumn(),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    /** 操作类型：created/updated/submitted/published/rejected/offlined/recycled/restored/rolled_back/archived/unarchived/moved */
    action: varchar({ length: 30 }).notNull(),
    /** 补充说明（驳回原因、移动目标栏目等） */
    detail: varchar({ length: 500 }),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    /** 冗余操作人昵称（防用户删除后时间线失名；系统任务为“系统”） */
    operatorName: varchar({ length: 50 }).notNull().default('系统'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('cms_content_op_logs_operator_idx').on(t.operatorId),
    index('cms_content_op_logs_content_idx').on(t.contentId, t.createdAt),
  ],
);

export type CmsContentOpLogRow = typeof cmsContentOpLogs.$inferSelect;

// ─── CMS 内容-副栏目关联（一文多栏目：主栏目在 cms_contents.channel_id，副栏目在此表）──
export const cmsContentChannels = pgTable(
  'cms_content_channels',
  {
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    channelId: integer()
      .notNull()
      .references(() => cmsChannels.id, { onDelete: 'cascade' }),
  },
  (t) => [
    index('cms_content_channels_channel_idx').on(t.channelId),
    primaryKey({ columns: [t.contentId, t.channelId] }),
  ],
);

export type CmsContentChannelRow = typeof cmsContentChannels.$inferSelect;

// ─── CMS 相关文章（手动关联；前台展示时不足可按标签自动补齐）───────────────────
export const cmsContentRelations = pgTable(
  'cms_content_relations',
  {
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    relatedId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    sort: sortColumn(),
  },
  (t) => [primaryKey({ columns: [t.contentId, t.relatedId] })],
);

export type CmsContentRelationRow = typeof cmsContentRelations.$inferSelect;

// ─── 内容版本快照（更新前自动留档，可回滚；每内容保留最近 N 版）─────────────────
export const cmsContentVersions = pgTable(
  'cms_content_versions',
  {
    id: idColumn(),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    title: varchar({ length: 255 }).notNull(),
    /** 完整可回滚快照（title/summary/body/extend/seo/属性等） */
    snapshot: jsonb().$type<Record<string, unknown>>().notNull(),
    remark: remarkColumn(200),
    ...auditColumns(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [uniqueIndex('cms_content_versions_content_ver_uq').on(t.contentId, t.version)],
);

export type CmsContentVersionRow = typeof cmsContentVersions.$inferSelect;

/**
 * 内容硬删除墓碑，供 Headless 增量同步输出 `op=delete`。
 *
 * 回收站是软删（同步侧表现为 `offline`），但「彻底删除」会让行消失，
 * 客户端按 `updated_at` 游标永远拉不到这条变更，本地缓存会残留已删内容。
 */
export const cmsContentTombstones = pgTable(
  'cms_content_tombstones',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    contentId: integer().notNull(),
    deletedAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cms_content_tombstones_content_uq').on(t.contentId),
    index('cms_content_tombstones_sync_idx').on(t.siteId, t.deletedAt, t.contentId),
  ],
);

export type CmsContentTombstoneRow = typeof cmsContentTombstones.$inferSelect;
