import { pgTable, varchar, integer, boolean, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { asyncTasks } from './tasks';
import type { CmsWidgetData, CmsPageBlock, CmsPagePresetParameter } from '@zenith/shared/cms';
import {
  cmsPageBlockAclSubjectTypeEnum,
  cmsPublishArtifactStatusEnum,
  cmsPublishTargetTypeEnum,
  cmsWidgetRefOwnerTypeEnum,
  cmsWidgetSourceTypeEnum,
  cmsWidgetStatusEnum,
  cmsWidgetTypeEnum,
} from './cms-enums';
import { cmsSites } from './cms-site-models';
import { cmsChannels } from './cms-channels';
import { cmsContents } from './cms-contents';

// ═══ 页面部件与可视化页面搭建 ══════════════════════════════════════════════════

// ─── 页面部件：结构化草稿 + 当前线上快照，不维护历史版本 ────────────────────────
export const cmsWidgets = pgTable(
  'cms_widgets',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    code: varchar({ length: 100 }).notNull(),
    type: cmsWidgetTypeEnum().notNull().default('manual-list'),
    schemaVersion: integer().notNull().default(1),
    draftData: jsonb().$type<CmsWidgetData>().notNull().default({ items: [] }),
    publishedData: jsonb().$type<CmsWidgetData>(),
    publishedName: varchar({ length: 100 }),
    draftRevision: integer().notNull().default(1),
    publishedRevision: integer().notNull().default(0),
    status: cmsWidgetStatusEnum().notNull().default('draft'),
    defaultRendererKey: varchar({ length: 50 }).notNull().default('list-sidebar'),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_widgets_site_code_uq').on(t.siteId, t.code),
    index('cms_widgets_site_status_idx').on(t.siteId, t.status),
  ],
);

export type CmsWidgetRow = typeof cmsWidgets.$inferSelect;

export type NewCmsWidget = typeof cmsWidgets.$inferInsert;

/**
 * 部件放置/反向引用。
 * page 行由 cms_pages.blocks 同步生成；theme_slot 行本身就是站点插槽绑定。
 */
export const cmsWidgetRefs = pgTable(
  'cms_widget_refs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    widgetId: integer()
      .notNull()
      .references(() => cmsWidgets.id, { onDelete: 'cascade' }),
    ownerType: cmsWidgetRefOwnerTypeEnum().notNull(),
    /** page = cms_pages.id；theme_slot = cms_sites.id */
    ownerId: integer().notNull(),
    /** page = block.id；theme_slot = slot key */
    field: varchar({ length: 100 }).notNull(),
    rendererKey: varchar({ length: 50 }).notNull(),
    styleProps: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_widget_refs_owner_field_uq').on(t.ownerType, t.ownerId, t.field),
    index('cms_widget_refs_widget_idx').on(t.widgetId),
    index('cms_widget_refs_site_owner_idx').on(t.siteId, t.ownerType, t.ownerId),
  ],
);

export type CmsWidgetRefRow = typeof cmsWidgetRefs.$inferSelect;

/** 已发布部件对实时内容/栏目的依赖索引；发布时整体重建，下线时清空。 */
export const cmsWidgetSourceRefs = pgTable(
  'cms_widget_source_refs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    widgetId: integer()
      .notNull()
      .references(() => cmsWidgets.id, { onDelete: 'cascade' }),
    itemId: varchar({ length: 100 }).notNull(),
    sourceType: cmsWidgetSourceTypeEnum().notNull(),
    sourceId: integer().notNull(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cms_widget_source_refs_widget_item_uq').on(t.widgetId, t.itemId),
    index('cms_widget_source_refs_source_idx').on(t.sourceType, t.sourceId),
    index('cms_widget_source_refs_site_idx').on(t.siteId),
  ],
);

export type CmsWidgetSourceRefRow = typeof cmsWidgetSourceRefs.$inferSelect;

// ─── 自定义页面（区块 JSON 装配，前台 /p/{slug}/；isHome 可接管站点首页）────────
export const cmsPages = pgTable(
  'cms_pages',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    /** 前台路径：/p/{slug}/ */
    slug: varchar({ length: 100 }).notNull(),
    /**
     * 自定义访问路径（不含前后斜杠，如 `about` / `zh/about` / `about.html`）。
     * 为空时回落 `p/{slug}/`。站点内唯一，且保存时校验不与保留路径、栏目路径冲突。
     */
    path: varchar({ length: 200 }),
    /** 接管站点首页（每站点最多一个生效） */
    isHome: boolean().notNull().default(false),
    /** 区块数组：{ id, type, props, displayCondition? }[]，类型见 shared CmsPageBlock */
    blocks: jsonb()
      .$type<
        {
          id: string;
          type: string;
          props: Record<string, unknown>;
          displayCondition?: CmsPageBlock['displayCondition'];
          presetSource?: CmsPageBlock['presetSource'];
        }[]
      >()
      .notNull()
      .default([]),
    /** guest/member 条件存在时为 true；静态构建和混合回写必须跳过。 */
    requiresDynamic: boolean().notNull().default(false),
    seoTitle: varchar({ length: 255 }),
    seoKeywords: varchar({ length: 500 }),
    seoDescription: varchar({ length: 500 }),
    status: statusColumn(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_pages_site_slug_uq').on(t.siteId, t.slug),
    // path 可空，仅对已设置的行做站点内唯一约束
    uniqueIndex('cms_pages_site_path_uq')
      .on(t.siteId, t.path)
      .where(sql`${t.path} IS NOT NULL`),
    index('cms_pages_site_idx').on(t.siteId),
  ],
);

export type CmsPageRow = typeof cmsPages.$inferSelect;

/** 站点组合主记录仅保存检索字段；区块和参数属于不可变版本。 */
export const cmsPagePresets = pgTable(
  'cms_page_presets',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    description: varchar({ length: 500 }),
    currentVersion: integer().notNull().default(1),
    blockCount: integer().notNull(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('cms_page_presets_site_idx').on(t.siteId)],
);

export type CmsPagePresetRow = typeof cmsPagePresets.$inferSelect;

/** 追加型快照：修改组合只追加版本，不更新历史版本和使用中的页面。 */
export const cmsPagePresetVersions = pgTable(
  'cms_page_preset_versions',
  {
    id: idColumn(),
    presetId: integer()
      .notNull()
      .references(() => cmsPagePresets.id, { onDelete: 'cascade' }),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    name: varchar({ length: 100 }).notNull(),
    description: varchar({ length: 500 }),
    blocks: jsonb().$type<CmsPageBlock[]>().notNull(),
    parameters: jsonb().$type<CmsPagePresetParameter[]>().notNull(),
    note: varchar({ length: 500 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cms_page_preset_versions_preset_version_uq').on(t.presetId, t.version),
    index('cms_page_preset_versions_site_idx').on(t.siteId),
  ],
);

export type CmsPagePresetVersionRow = typeof cmsPagePresetVersions.$inferSelect;

// ─── 页面区块管理 ACL（配置后 fail-closed；未配置继承页面编辑权限）─────────────
export const cmsPageBlockAcls = pgTable(
  'cms_page_block_acls',
  {
    id: idColumn(),
    pageId: integer()
      .notNull()
      .references(() => cmsPages.id, { onDelete: 'cascade' }),
    blockId: varchar({ length: 100 }).notNull(),
    subjectType: cmsPageBlockAclSubjectTypeEnum().notNull(),
    subjectId: integer().notNull(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cms_page_block_acls_grant_uq').on(t.pageId, t.blockId, t.subjectType, t.subjectId),
    index('cms_page_block_acls_block_idx').on(t.pageId, t.blockId),
    index('cms_page_block_acls_subject_idx').on(t.subjectType, t.subjectId),
  ],
);

export type CmsPageBlockAclRow = typeof cmsPageBlockAcls.$inferSelect;

// ─── CMS 发布产物事实（队列状态复用 async_tasks，不另建发布任务表）──────────────
export const cmsPublishArtifacts = pgTable(
  'cms_publish_artifacts',
  {
    id: idColumn(),
    taskId: integer()
      .notNull()
      .references(() => asyncTasks.id, { onDelete: 'cascade' }),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    targetType: cmsPublishTargetTypeEnum().notNull(),
    contentId: integer().references(() => cmsContents.id, { onDelete: 'set null' }),
    channelId: integer().references(() => cmsChannels.id, { onDelete: 'set null' }),
    pageId: integer().references(() => cmsPages.id, { onDelete: 'set null' }),
    themeCode: varchar({ length: 50 }),
    path: varchar({ length: 1000 }).notNull(),
    url: varchar({ length: 1000 }),
    checksum: varchar({ length: 64 }),
    size: integer(),
    /** 写入该产物时站点的公开修订号；用于拒绝旧任务晚写的文件。 */
    publicRevision: integer().notNull().default(0),
    status: cmsPublishArtifactStatusEnum().notNull(),
    error: text(),
    generatedAt: timestamptz(),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_publish_artifacts_content_idx').on(t.contentId),
    index('cms_publish_artifacts_channel_idx').on(t.channelId),
    uniqueIndex('cms_publish_artifacts_task_path_uq').on(t.taskId, t.path),
    index('cms_publish_artifacts_site_time_idx').on(t.siteId, t.createdAt),
    index('cms_publish_artifacts_task_status_idx').on(t.taskId, t.status),
    index('cms_publish_artifacts_target_idx').on(t.targetType, t.contentId, t.channelId),
  ],
);

export type CmsPublishArtifactRow = typeof cmsPublishArtifacts.$inferSelect;
