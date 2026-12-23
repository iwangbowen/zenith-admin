import { pgTable, varchar, integer, boolean, primaryKey, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns, users } from './core';
import type { CmsDistributionFilters } from '@zenith/shared/cms';
import {
  cmsChannelDetailPathRuleEnum,
  cmsChannelStaticModeEnum,
  cmsChannelTypeEnum,
  cmsDistributionConflictStrategyEnum,
  cmsDistributionModeEnum,
} from './cms-enums';
import { cmsModels, cmsSites } from './cms-site-models';

// ─── CMS 栏目（树形，list=列表 / page=单页 / link=外链）─────────────────────────
export const cmsChannels = pgTable(
  'cms_channels',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 父栏目 id，0 = 顶级（与 menus 表约定一致，删除守卫在 service 层） */
    parentId: integer().notNull().default(0),
    modelId: integer().references(() => cmsModels.id, { onDelete: 'set null' }),
    name: varchar({ length: 100 }).notNull(),
    /**
     * 栏目标识（站内唯一）—— 模板 / 页面搭建区块 / 内链 / 开放 API 的稳定引用。
     *
     * 与 `slug` 的分工：`slug` 是 URL 片段，改了 URL 就变（要配 301）；`code` 是程序引用标识，
     * 移动栏目、改 slug、站点复制后都不变，因此 `entity:channel@news` 这类内链跨站点依然有效。
     */
    code: varchar({ length: 50 }).notNull(),
    /** URL 路径段（本级） */
    slug: varchar({ length: 100 }).notNull(),
    /** 完整 URL 路径（各级 slug 以 / 连接，保存时由 service 重算） */
    path: varchar({ length: 255 }).notNull(),
    type: cmsChannelTypeEnum().notNull().default('list'),
    /** type=link 时的跳转地址 */
    linkUrl: varchar({ length: 500 }),
    /** 覆盖主题默认模板名（列表页 / 详情页） */
    listTemplate: varchar({ length: 50 }),
    detailTemplate: varchar({ length: 50 }),
    /** 静态化模式：inherit = 跟随站点，其余覆盖站点设置 */
    staticMode: cmsChannelStaticModeEnum().notNull().default('inherit'),
    /** 详情页静态产物目录归档策略（内容 static_path 非空时不生效） */
    detailPathRule: cmsChannelDetailPathRuleEnum().notNull().default('none'),
    pageSize: integer().notNull().default(20),
    /** type=page 时的单页富文本内容 */
    pageContent: text(),
    // 栏目级 SEO（覆盖站点默认）
    seoTitle: varchar({ length: 255 }),
    seoKeywords: varchar({ length: 500 }),
    seoDescription: varchar({ length: 500 }),
    image: varchar({ length: 500 }),
    /** 是否在前台导航显示 */
    visible: boolean().notNull().default(true),
    status: statusColumn(),
    sort: sortColumn(),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_channels_site_path_uq').on(t.siteId, t.path),
    uniqueIndex('cms_channels_site_code_uq').on(t.siteId, t.code),
    index('cms_channels_site_parent_idx').on(t.siteId, t.parentId),
  ],
);

export type CmsChannelRow = typeof cmsChannels.$inferSelect;

export type NewCmsChannel = typeof cmsChannels.$inferInsert;

// ─── CMS 受治理内容分发规则（执行记录与行级结果复用 async_tasks/items）──────────
export const cmsDistributionRules = pgTable(
  'cms_distribution_rules',
  {
    id: idColumn(),
    name: varchar({ length: 100 }).notNull(),
    sourceSiteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'restrict' }),
    sourceChannelId: integer().references(() => cmsChannels.id, { onDelete: 'restrict' }),
    targetSiteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'restrict' }),
    targetChannelId: integer()
      .notNull()
      .references(() => cmsChannels.id, { onDelete: 'restrict' }),
    mode: cmsDistributionModeEnum().notNull().default('copy'),
    conflictStrategy: cmsDistributionConflictStrategyEnum().notNull().default('skip'),
    filters: jsonb()
      .$type<CmsDistributionFilters>()
      .notNull()
      .default({
        statuses: ['published'],
        contentTypes: [],
        keyword: null,
        publishedFrom: null,
        publishedTo: null,
      }),
    scheduleCron: varchar({ length: 100 }),
    nextRunAt: timestamptz(),
    lastRunAt: timestamptz(),
    status: statusColumn(),
    /** 规则变更 fence；每次编辑/启停 +1，旧任务协作取消。 */
    revision: integer().notNull().default(1),
    remark: remarkColumn(500),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_distribution_rules_source_idx').on(t.sourceSiteId, t.sourceChannelId, t.status),
    index('cms_distribution_rules_target_idx').on(t.targetSiteId, t.targetChannelId, t.status),
    index('cms_distribution_rules_due_idx').on(t.mode, t.status, t.nextRunAt),
  ],
);

export type CmsDistributionRuleRow = typeof cmsDistributionRules.$inferSelect;

export type NewCmsDistributionRule = typeof cmsDistributionRules.$inferInsert;

// ─── 栏目数据权限（绑定后该用户仅可管理绑定栏目下的内容；未绑定用户不受限）────
export const cmsChannelUsers = pgTable(
  'cms_channel_users',
  {
    channelId: integer()
      .notNull()
      .references(() => cmsChannels.id, { onDelete: 'cascade' }),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index('cms_channel_users_user_idx').on(t.userId)],
);

export type CmsChannelUserRow = typeof cmsChannelUsers.$inferSelect;
