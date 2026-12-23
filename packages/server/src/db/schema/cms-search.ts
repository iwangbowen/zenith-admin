import { pgTable, varchar, integer, boolean, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { cmsDeviceTypeEnum, cmsSearchWordTypeEnum } from './cms-enums';
import { cmsSites } from './cms-site-models';

// ─── 前台搜索日志（搜索量趋势 / 无结果词榜；原始日志保留 90 天）──────────────────
export const cmsSearchLogs = pgTable(
  'cms_search_logs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    keyword: varchar({ length: 64 }).notNull(),
    resultCount: integer().notNull().default(0),
    ip: varchar({ length: 64 }),
    deviceType: cmsDeviceTypeEnum().notNull().default('pc'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('cms_search_logs_site_time_idx').on(t.siteId, t.createdAt),
    index('cms_search_logs_keyword_idx').on(t.siteId, t.keyword),
  ],
);

export type CmsSearchLogRow = typeof cmsSearchLogs.$inferSelect;

// ─── 搜索引擎推送日志（百度普通收录 / IndexNow）─────────────────────────────────
export const cmsPushLogs = pgTable(
  'cms_push_logs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** baidu | indexnow */
    engine: varchar({ length: 20 }).notNull(),
    urls: jsonb().$type<string[]>().notNull(),
    success: boolean().notNull(),
    statusCode: integer(),
    response: text(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('cms_push_logs_site_idx').on(t.siteId, t.createdAt)],
);

export type CmsPushLogRow = typeof cmsPushLogs.$inferSelect;

// ═══ P3 Batch1 ════════════════════════════════════════════════════════════════

// ─── 检索自定义词典（jieba 运行时加载；删除词条需重启进程才彻底失效）─────────────
export const cmsSearchWords = pgTable(
  'cms_search_words',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    word: varchar({ length: 50 }).notNull(),
    synonyms: jsonb().$type<string[]>().notNull().default([]),
    type: cmsSearchWordTypeEnum().notNull().default('extension'),
    groupName: varchar({ length: 100 }).notNull().default('默认分组'),
    /** 词频权重（越大越优先成词），jieba 用户词典格式 */
    weight: integer().notNull().default(1000),
    status: statusColumn(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_search_words_site_type_word_uq').on(t.siteId, t.type, t.word),
    index('cms_search_words_site_group_idx').on(t.siteId, t.type, t.groupName),
  ],
);

export type CmsSearchWordRow = typeof cmsSearchWords.$inferSelect;

// ─── 可管理热词分组与词条（实时热度仍存 Redis ZSET）────────────────────────────
export const cmsHotwordGroups = pgTable(
  'cms_hotword_groups',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    sort: sortColumn(),
    status: statusColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_hotword_groups_site_name_uq').on(t.siteId, t.name),
    index('cms_hotword_groups_site_sort_idx').on(t.siteId, t.sort),
  ],
);

export type CmsHotwordGroupRow = typeof cmsHotwordGroups.$inferSelect;

export const cmsHotwords = pgTable(
  'cms_hotwords',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    groupId: integer().references(() => cmsHotwordGroups.id, { onDelete: 'set null' }),
    keyword: varchar({ length: 100 }).notNull(),
    sort: sortColumn(),
    status: statusColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_hotwords_site_keyword_uq').on(t.siteId, t.keyword),
    index('cms_hotwords_site_group_sort_idx').on(t.siteId, t.groupId, t.sort),
  ],
);

export type CmsHotwordRow = typeof cmsHotwords.$inferSelect;
