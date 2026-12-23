import { pgTable, varchar, integer, boolean, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { cmsCollectItemStatusEnum } from './cms-enums';
import { cmsSites } from './cms-site-models';
import { cmsChannels } from './cms-channels';
import { cmsContents } from './cms-contents';

// ─── 采集规则（列表页翻页 + CSS 选择器抽取，任务中心执行）───────────────────────
export const cmsCollectRules = pgTable(
  'cms_collect_rules',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 采集入库的目标栏目 */
    channelId: integer()
      .notNull()
      .references(() => cmsChannels.id, { onDelete: 'restrict' }),
    name: varchar({ length: 100 }).notNull(),
    /** 列表页 URL 模板，{page} 占位翻页（无占位则只抓单页） */
    listUrl: varchar({ length: 500 }).notNull(),
    pageStart: integer().notNull().default(1),
    pageEnd: integer().notNull().default(1),
    /** 列表页条目链接选择器（a 元素或含 a 的容器） */
    listSelector: varchar({ length: 200 }).notNull(),
    titleSelector: varchar({ length: 200 }).notNull(),
    bodySelector: varchar({ length: 200 }).notNull(),
    summarySelector: varchar({ length: 200 }),
    coverSelector: varchar({ length: 200 }),
    /** 正文清洗：待移除节点的选择器数组（广告/推荐位等） */
    removeSelectors: jsonb().$type<string[]>().notNull().default([]),
    /** 采集后直接发布（否则入草稿箱待人工处理） */
    autoPublish: boolean().notNull().default(false),
    /** 正文远程图片本地化（下载转存文件中心并替换 src） */
    localizeImages: boolean().notNull().default(false),
    /** 单次执行最大采集条数 */
    maxItems: integer().notNull().default(50),
    status: statusColumn(),
    lastRunAt: timestamptz(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('cms_collect_rules_channel_idx').on(t.channelId), index('cms_collect_rules_site_idx').on(t.siteId)],
);

export type CmsCollectRuleRow = typeof cmsCollectRules.$inferSelect;

// ─── 采集明细（URL 去重 + 结果留痕）────────────────────────────────────────────
export const cmsCollectItems = pgTable(
  'cms_collect_items',
  {
    id: idColumn(),
    ruleId: integer()
      .notNull()
      .references(() => cmsCollectRules.id, { onDelete: 'cascade' }),
    url: varchar({ length: 500 }).notNull(),
    title: varchar({ length: 255 }),
    status: cmsCollectItemStatusEnum().notNull(),
    /** 成功入库的内容 id */
    contentId: integer().references(() => cmsContents.id, { onDelete: 'set null' }),
    error: varchar({ length: 500 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('cms_collect_items_content_idx').on(t.contentId),
    uniqueIndex('cms_collect_items_rule_url_uq').on(t.ruleId, t.url),
    index('cms_collect_items_rule_idx').on(t.ruleId, t.createdAt),
  ],
);

export type CmsCollectItemRow = typeof cmsCollectItems.$inferSelect;
