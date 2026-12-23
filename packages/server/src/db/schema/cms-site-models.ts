import { pgTable, varchar, integer, boolean, primaryKey, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn } from './common';
import { auditColumns, users } from './core';
import type { CmsFieldConfiguration } from '@zenith/shared/cms';
import { cmsFieldOptionSourceEnum, cmsFieldTypeEnum, cmsStaticModeEnum } from './cms-enums';

// ─── CMS 站点（站群支持：一站一域名一主题）──────────────────────────────────────
export const cmsSites = pgTable(
  'cms_sites',
  {
    id: idColumn(),
    /** 站群父站点；null 为根站点。层级约束由服务层在全局层级锁内维护。 */
    parentId: integer().references((): AnyPgColumn => cmsSites.id, { onDelete: 'restrict' }),
    name: varchar({ length: 100 }).notNull(),
    /** 站点唯一标识：静态目录名 / 预览路径（/__cms/{code}）*/
    code: varchar({ length: 50 }).notNull().unique(),
    /** 绑定主域名（host，如 www.example.com），前台按 Host 匹配站点 */
    domain: varchar({ length: 255 }),
    /** 别名域名列表（同样路由到本站点） */
    aliasDomains: jsonb().$type<string[]>().notNull().default([]),
    /** 未匹配到域名时的兜底默认站点（全局至多一个） */
    isDefault: boolean().notNull().default(false),
    // SEO 默认值（站点级 TDK，可被栏目/内容覆盖）
    title: varchar({ length: 200 }),
    keywords: varchar({ length: 500 }),
    description: varchar({ length: 1000 }),
    logo: varchar({ length: 500 }),
    favicon: varchar({ length: 500 }),
    icp: varchar({ length: 100 }),
    copyright: varchar({ length: 255 }),
    /** 内置主题名（cms/themes/registry 注册的主题） */
    theme: varchar({ length: 50 }).notNull().default('default'),
    /** 站点级扩展模型（对标 XModel 站点/栏目/内容三级绑定的站点级） */
    modelId: integer().references(() => cmsModels.id, { onDelete: 'set null' }),
    /** 站点扩展模型字段值（key = cms_model_fields.name），主题可直接读取 */
    extend: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** 主题生命周期事件修订号；每次激活/停用/回滚原子 +1，并进入发布任务幂等键。 */
    themeRevision: integer().notNull().default(0),
    /** 站点/栏目/内容/页面模板引用修订号；引用写入与主题健康检查的 TOCTOU 屏障。 */
    templateRefsRevision: integer().notNull().default(0),
    /** 影响公开渲染的数据修订号；发布任务与静态产物 fence 使用。 */
    publicRevision: integer().notNull().default(0),
    /** 静态化模式：dynamic=纯 SSR；hybrid=miss 渲染并回写静态；static=仅发布时生成 */
    staticMode: cmsStaticModeEnum().notNull().default('hybrid'),
    /** robots.txt 内容（每站点独立） */
    robots: text(),
    /** 主题参数 / URL 规则等站点级配置 */
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: statusColumn(),
    sort: sortColumn(),
    remark: text(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_sites_domain_uq')
      .on(t.domain)
      .where(sql`${t.domain} is not null`),
    uniqueIndex('cms_sites_default_uq')
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    index('cms_sites_parent_idx').on(t.parentId, t.sort, t.id),
  ],
);

export type CmsSiteRow = typeof cmsSites.$inferSelect;

export type NewCmsSite = typeof cmsSites.$inferInsert;

// ─── CMS 站点逐项显式继承开关（值仍存站点本身，resolver 按字段选择来源）──────────
export const cmsSiteInheritances = pgTable('cms_site_inheritances', {
  siteId: integer()
    .primaryKey()
    .references(() => cmsSites.id, { onDelete: 'cascade' }),
  seoTitle: boolean().notNull().default(false),
  seoKeywords: boolean().notNull().default(false),
  seoDescription: boolean().notNull().default(false),
  staticMode: boolean().notNull().default(false),
  reviewMode: boolean().notNull().default(false),
  webhook: boolean().notNull().default(false),
  cdn: boolean().notNull().default(false),
  theme: boolean().notNull().default(false),
  themeConfig: boolean().notNull().default(false),
  templates: boolean().notNull().default(false),
  revision: integer().notNull().default(0),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CmsSiteInheritanceRow = typeof cmsSiteInheritances.$inferSelect;

// ─── CMS 内容模型（元数据驱动的自定义字段体系）─────────────────────────────────
export const cmsModels = pgTable('cms_models', {
  id: idColumn(),
  publishedVersionId: integer(),
  hasUnpublishedChanges: boolean().notNull().default(false),
  /** 归属站点：NULL = 平台共享（全部站点可用）；非空 = 该站点专属（其他站点不可见、不可绑定） */
  ownerSiteId: integer().references((): AnyPgColumn => cmsSites.id, { onDelete: 'cascade' }),
  name: varchar({ length: 100 }).notNull(),
  code: varchar({ length: 50 }).notNull().unique(),
  description: text(),
  /** 系统内置模型（article/page 等）不可删除 */
  isSystem: boolean().notNull().default(false),
  status: statusColumn(),
  sort: sortColumn(),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CmsModelRow = typeof cmsModels.$inferSelect;

export type NewCmsModel = typeof cmsModels.$inferInsert;

// ─── CMS 模型字段定义（内容 extend JSONB 的字段元数据）──────────────────────────
export const cmsModelFields = pgTable(
  'cms_model_fields',
  {
    id: idColumn(),
    modelId: integer()
      .notNull()
      .references(() => cmsModels.id, { onDelete: 'cascade' }),
    /** 字段标识（extend JSONB 的 key，小写字母/数字/下划线） */
    name: varchar({ length: 50 }).notNull(),
    label: varchar({ length: 100 }).notNull(),
    fieldType: cmsFieldTypeEnum().notNull().default('text'),
    configuration: jsonb().$type<CmsFieldConfiguration>(),
    required: boolean().notNull().default(false),
    /** 是否纳入全文检索索引 */
    searchable: boolean().notNull().default(false),
    showInList: boolean().notNull().default(false),
    /** 是否在前台详情页「模型字段表」中展示（Theme API ctx.content.modelFields 消费） */
    showInDetail: boolean().notNull().default(false),
    /** 详情展示分组标题（如「文件信息」）；空 = 默认分组 */
    detailGroup: varchar({ length: 50 }),
    /** 详情展示排序（组内） */
    detailSort: integer().notNull().default(0),
    placeholder: varchar({ length: 200 }),
    defaultValue: text(),
    /** 选项来源：manual=下方 options 手工维护；dict=引用 dictCode 指向的系统字典 */
    optionSource: cmsFieldOptionSourceEnum().notNull().default('manual'),
    /** optionSource=dict 时引用的字典编码（dicts.code） */
    dictCode: varchar({ length: 64 }),
    /** select/radio/checkbox 的选项（optionSource=manual 时生效） */
    options: jsonb().$type<{ label: string; value: string }[]>(),
    sort: sortColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_model_fields_model_name_uq').on(t.modelId, t.name)],
);

export type CmsModelFieldRow = typeof cmsModelFields.$inferSelect;

export type NewCmsModelField = typeof cmsModelFields.$inferInsert;

// ─── 站点数据权限（绑定后仅可管理绑定站点；未绑定用户不受限）────────────────────
export const cmsSiteUsers = pgTable(
  'cms_site_users',
  {
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [index('cms_site_users_user_idx').on(t.userId), primaryKey({ columns: [t.siteId, t.userId] })],
);

export type CmsSiteUserRow = typeof cmsSiteUsers.$inferSelect;

/**
 * 开放应用的 CMS 站点/栏目授权（Headless 写入的 fail-closed 边界）。
 *
 * 持有 `cms:write` scope 只说明「这个应用可以调用写接口」，不等于「可以写任意站点」。
 * 与人类侧的 `cms_site_users` / `cms_channel_users` 同构：未显式授权一律拒绝。
 */
export const cmsOpenAppGrants = pgTable(
  'cms_open_app_grants',
  {
    id: idColumn(),
    /** 开放应用 AppKey（= oauth2_clients.client_id） */
    clientId: varchar({ length: 64 }).notNull(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 允许写入的栏目 id；空数组 = 该站点全部栏目 */
    channelIds: integer().array().notNull().default([]),
    /** 是否允许直接发布（还需 cms:publish scope 与站点开关同时成立） */
    canPublish: boolean().notNull().default(false),
    status: statusColumn(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_open_app_grants_client_site_uq').on(t.clientId, t.siteId),
    index('cms_open_app_grants_client_idx').on(t.clientId),
    index('cms_open_app_grants_site_idx').on(t.siteId),
  ],
);

export type CmsOpenAppGrantRow = typeof cmsOpenAppGrants.$inferSelect;
