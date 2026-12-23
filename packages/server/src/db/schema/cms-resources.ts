import { pgTable, varchar, integer, boolean, uniqueIndex, index, uuid as pgUuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestampColumns, idColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { cmsResourceOwnerTypeEnum, cmsResourceTypeEnum } from './cms-enums';
import { cmsSites } from './cms-site-models';

export const cmsResourceFolders = pgTable(
  'cms_resource_folders',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** null = 根目录；规范化自关联，删除前由 service 做非空保护 */
    parentId: integer().references((): AnyPgColumn => cmsResourceFolders.id, { onDelete: 'restrict' }),
    name: varchar({ length: 100 }).notNull(),
    sort: sortColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_resource_folders_parent_idx').on(t.parentId),
    uniqueIndex('cms_resource_folders_site_parent_name_uq')
      .on(t.siteId, t.parentId, t.name)
      .where(sql`${t.parentId} is not null`),
    uniqueIndex('cms_resource_folders_site_root_name_uq')
      .on(t.siteId, t.name)
      .where(sql`${t.parentId} is null`),
    index('cms_resource_folders_site_parent_idx').on(t.siteId, t.parentId),
  ],
);

export type CmsResourceFolderRow = typeof cmsResourceFolders.$inferSelect;

export const cmsResources = pgTable(
  'cms_resources',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    folderId: integer().references(() => cmsResourceFolders.id, { onDelete: 'set null' }),
    type: cmsResourceTypeEnum().notNull().default('image'),
    name: varchar({ length: 255 }).notNull(),
    url: varchar({ length: 500 }).notNull(),
    thumbUrl: varchar({ length: 500 }),
    /** 底层 managed_files id（手动登记的外链素材为 null） */
    fileId: pgUuid(),
    /**
     * 本素材是否拥有底层物理文件。
     *
     * `false` 表示文件由别处（文件中心、来源站点）持有，本行只是引用登记：
     * 从文件中心选图时自动登记的素材、站点导入复制出的素材都属于这类。
     * 删除素材时只有 `true` 才允许联动删除物理文件，否则会把其他模块/站点还在用的文件删掉。
     */
    ownsFile: boolean().notNull().default(true),
    size: integer().notNull().default(0),
    width: integer(),
    height: integer(),
    mimeType: varchar({ length: 128 }),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_resources_site_type_idx').on(t.siteId, t.type),
    index('cms_resources_site_folder_idx').on(t.siteId, t.folderId),
    index('cms_resources_file_idx').on(t.fileId),
    // URL → 素材 id 归一化查询依赖它，同时防止同站点重复登记同一文件
    uniqueIndex('cms_resources_site_url_uq').on(t.siteId, t.url),
  ],
);

export type CmsResourceRow = typeof cmsResources.$inferSelect;

/**
 * 素材反向引用索引。
 *
 * 素材在业务对象中以 `cms-res://{id}` 句柄存储，owner 每次写入时在**同一事务内**
 * 按 owner 维度整体重建自己的引用行（先删后插），因此索引不会漂移。
 * 孤立素材判定、删除保护与引用明细全部由本表的索引查询完成，
 * 避免「按 URL 子串对多表做全表 LIKE 扫描」的 O(N×M) 开销。
 */
export const cmsResourceRefs = pgTable(
  'cms_resource_refs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    resourceId: integer()
      .notNull()
      .references(() => cmsResources.id, { onDelete: 'cascade' }),
    ownerType: cmsResourceOwnerTypeEnum().notNull(),
    ownerId: integer().notNull(),
    /** 承载引用的字段路径，如 coverImage / body / extend.photos */
    field: varchar({ length: 64 }).notNull(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cms_resource_refs_uq').on(t.resourceId, t.ownerType, t.ownerId, t.field),
    index('cms_resource_refs_resource_idx').on(t.resourceId),
    index('cms_resource_refs_site_idx').on(t.siteId),
    index('cms_resource_refs_owner_idx').on(t.ownerType, t.ownerId),
  ],
);

export type CmsResourceRefRow = typeof cmsResourceRefs.$inferSelect;
