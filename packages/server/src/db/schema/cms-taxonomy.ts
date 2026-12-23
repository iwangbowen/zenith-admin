import { pgTable, varchar, integer, boolean, primaryKey, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn } from './common';
import { auditColumns } from './core';
import { cmsSites } from './cms-site-models';
import { cmsContents } from './cms-contents';

/** Vocabularies govern terms; unbound tags remain free-form editorial labels. */
export const cmsVocabularies = pgTable(
  'cms_vocabularies',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    code: varchar({ length: 80 }).notNull(),
    description: text(),
    modelIds: jsonb().$type<number[]>().notNull().default([]),
    required: boolean().notNull().default(false),
    maxSelections: integer().notNull().default(10),
    status: statusColumn(),
    sort: sortColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_vocabularies_site_code_uq').on(t.siteId, t.code)],
);

// ─── CMS 标签 / 受控词条（复用稳定内容关系和公开聚合路径）────────────────────
export const cmsTags = pgTable(
  'cms_tags',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 50 }).notNull(),
    slug: varchar({ length: 100 }).notNull(),
    /** 标签分组（可空；同组标签在管理页聚合展示） */
    groupName: varchar({ length: 50 }),
    vocabularyId: integer().references(() => cmsVocabularies.id, { onDelete: 'restrict' }),
    parentId: integer().references((): AnyPgColumn => cmsTags.id, { onDelete: 'restrict' }),
    aliases: jsonb().$type<string[]>().notNull().default([]),
    localeLabels: jsonb().$type<Record<string, string>>().notNull().default({}),
    /** 冗余计数（打标/移除时由 service 维护） */
    contentCount: integer().notNull().default(0),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_tags_site_name_uq').on(t.siteId, t.name),
    uniqueIndex('cms_tags_site_slug_uq').on(t.siteId, t.slug),
  ],
);

export type CmsTagRow = typeof cmsTags.$inferSelect;

export type NewCmsTag = typeof cmsTags.$inferInsert;

// ─── CMS 内容-标签关联 ─────────────────────────────────────────────────────────
export const cmsContentTags = pgTable(
  'cms_content_tags',
  {
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    tagId: integer()
      .notNull()
      .references(() => cmsTags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.contentId, t.tagId] })],
);

export type CmsContentTagRow = typeof cmsContentTags.$inferSelect;

// ─── CMS 友链分组（独立实体：需排序与稳定 code 供主题按组取数，字符串分组表达不了）───
export const cmsFriendLinkGroups = pgTable(
  'cms_friend_link_groups',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    /** 分组标识（站内唯一）：主题按组取数的稳定引用，改名不影响 */
    code: varchar({ length: 50 }).notNull(),
    status: statusColumn(),
    sort: sortColumn(),
    remark: text(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_friend_link_groups_site_code_uq').on(t.siteId, t.code),
    index('cms_friend_link_groups_site_sort_idx').on(t.siteId, t.sort, t.id),
  ],
);

export type CmsFriendLinkGroupRow = typeof cmsFriendLinkGroups.$inferSelect;

export type NewCmsFriendLinkGroup = typeof cmsFriendLinkGroups.$inferInsert;

// ─── CMS 友情链接 ─────────────────────────────────────────────────────────────
export const cmsFriendLinks = pgTable(
  'cms_friend_links',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 所属分组；空 = 未分组（主题渲染时归入默认块） */
    groupId: integer().references(() => cmsFriendLinkGroups.id, { onDelete: 'set null' }),
    name: varchar({ length: 100 }).notNull(),
    url: varchar({ length: 500 }).notNull(),
    logo: varchar({ length: 500 }),
    status: statusColumn(),
    sort: sortColumn(),
    remark: text(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('cms_friend_links_site_group_idx').on(t.siteId, t.groupId, t.sort, t.id)],
);

export type CmsFriendLinkRow = typeof cmsFriendLinks.$inferSelect;

export type NewCmsFriendLink = typeof cmsFriendLinks.$inferInsert;

// ─── 301/302 重定向 ───────────────────────────────────────────────────────────
export const cmsRedirects = pgTable(
  'cms_redirects',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 站内来源路径（以 / 开头，如 /old-news/1.html） */
    fromPath: varchar({ length: 500 }).notNull(),
    /** 目标地址（站内路径或完整 URL） */
    toUrl: varchar({ length: 500 }).notNull(),
    /** 301=永久 302=临时 */
    redirectType: integer().notNull().default(301),
    status: statusColumn(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_redirects_site_from_uq').on(t.siteId, t.fromPath)],
);

export type CmsRedirectRow = typeof cmsRedirects.$inferSelect;

// ─── 内链词（正文关键词自动加链，SEO 内链建设）─────────────────────────────────
export const cmsLinkWords = pgTable(
  'cms_link_words',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    keyword: varchar({ length: 50 }).notNull(),
    url: varchar({ length: 500 }).notNull(),
    /** 每篇正文最多替换次数 */
    maxReplaces: integer().notNull().default(1),
    status: statusColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_link_words_site_keyword_uq').on(t.siteId, t.keyword)],
);

export type CmsLinkWordRow = typeof cmsLinkWords.$inferSelect;
