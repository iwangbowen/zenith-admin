import { pgTable, varchar, integer, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { members } from './member';
import { cmsAdEventTypeEnum, cmsDeviceTypeEnum } from './cms-enums';
import { cmsSites } from './cms-site-models';

// ─── 广告效果日聚合（曝光/点击；CTR 报表用）─────────────────────────────────────
export const cmsAdStats = pgTable(
  'cms_ad_stats',
  {
    id: idColumn(),
    adId: integer()
      .notNull()
      .references(() => cmsAds.id, { onDelete: 'cascade' }),
    /** 统计日（YYYY-MM-DD） */
    statDate: varchar({ length: 10 }).notNull(),
    views: integer().notNull().default(0),
    clicks: integer().notNull().default(0),
  },
  (t) => [uniqueIndex('cms_ad_stats_ad_date_uq').on(t.adId, t.statDate)],
);

export type CmsAdStatRow = typeof cmsAdStats.$inferSelect;

// ─── 广告事件明细（append-only；按 occurred_at 范围索引，便于未来按月分区）──────
export const cmsAdEvents = pgTable(
  'cms_ad_events',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 事实快照 ID，不设 FK：广告/广告位删除后事件仍保留至 retention 清理。 */
    adId: integer().notNull(),
    slotId: integer().notNull(),
    eventType: cmsAdEventTypeEnum().notNull(),
    occurredAt: timestamptz().defaultNow().notNull(),
    /** 服务端加盐 SHA-256；绝不保存明文 IP。 */
    visitorHash: varchar({ length: 64 }).notNull(),
    ipHash: varchar({ length: 64 }).notNull(),
    userAgent: varchar({ length: 500 }),
    device: cmsDeviceTypeEnum().notNull().default('pc'),
    referrer: varchar({ length: 1000 }),
    path: varchar({ length: 500 }),
    memberId: integer().references(() => members.id, { onDelete: 'set null' }),
    /** 事件类型 + 广告 + 访客 + 防刷时间桶的摘要，数据库唯一约束为最终幂等屏障。 */
    dedupeKey: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    uniqueIndex('cms_ad_events_dedupe_uq').on(t.dedupeKey),
    index('cms_ad_events_site_time_idx').on(t.siteId, t.occurredAt, t.id),
    index('cms_ad_events_ad_time_idx').on(t.adId, t.occurredAt, t.id),
    index('cms_ad_events_slot_time_idx').on(t.slotId, t.occurredAt, t.id),
    index('cms_ad_events_type_device_time_idx').on(t.eventType, t.device, t.occurredAt),
  ],
);

export type CmsAdEventRow = typeof cmsAdEvents.$inferSelect;

// ─── 广告位 / 广告投放 ─────────────────────────────────────────────────────────
export const cmsAdSlots = pgTable(
  'cms_ad_slots',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 模板引用标识（如 home-ad） */
    code: varchar({ length: 50 }).notNull(),
    name: varchar({ length: 100 }).notNull(),
    remark: remarkColumn(200),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_ad_slots_site_code_uq').on(t.siteId, t.code)],
);

export type CmsAdSlotRow = typeof cmsAdSlots.$inferSelect;

export const cmsAds = pgTable('cms_ads', {
  id: idColumn(),
  slotId: integer()
    .notNull()
    .references(() => cmsAdSlots.id, { onDelete: 'cascade' }),
  name: varchar({ length: 100 }).notNull(),
  image: varchar({ length: 500 }),
  linkUrl: varchar({ length: 500 }),
  /** 投放时间窗（空 = 不限） */
  startAt: timestamptz(),
  endAt: timestamptz(),
  /** 点击计数（前台经由公开广告点击中转累加） */
  clickCount: integer().notNull().default(0),
  /** 曝光计数（前台页面加载 beacon 批量上报累加） */
  viewCount: integer().notNull().default(0),
  sort: sortColumn(),
  status: statusColumn(),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CmsAdRow = typeof cmsAds.$inferSelect;
