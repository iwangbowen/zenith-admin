import type { RetentionPolicyDefinition } from './types';
import { db } from '../../db';
import { cmsDeliveryRunExpiry } from './policies-shared';
import { sql } from 'drizzle-orm';

export const CMS_POLICIES_HEAD: readonly RetentionPolicyDefinition[] = [
  {
    key: 'cms_delivery_runs',
    title: 'CMS 交付验证记录',
    module: 'CMS内容管理',
    tableName: 'cms_delivery_runs',
    timeColumn: 'created_at',
    defaultDays: 365,
    mode: 'custom',
    run: async (days, batchSize) => {
      if (days <= 0) return 0;
      const rows = await db.execute<{ id: number }>(sql`delete from cms_delivery_runs where id in (
        select r.id from cms_delivery_runs r where ${cmsDeliveryRunExpiry(days)}
        order by r.id limit ${batchSize} for update skip locked
      ) returning id`);
      return rows.length;
    },
    previewPending: async (days) => {
      if (days <= 0) return 0;
      const [row] = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from cms_delivery_runs r where ${cmsDeliveryRunExpiry(days)}`,
      );
      return row?.count ?? 0;
    },
    description:
      '交付探测与缓存刷新历史保留一年；仅清理历史终态记录，保护各站点最新验证记录及激活、缓存刷新、探测中的记录。',
  },
  {
    key: 'cms_telemetry_receipts',
    title: 'CMS 采集接收记录',
    module: 'CMS内容管理',
    tableName: 'cms_telemetry_receipts',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '采集接收、拒绝与重复诊断，不参与业务访问统计。',
  },
  {
    key: 'cms_telemetry_outbox',
    title: 'CMS 转化投递记录',
    module: 'CMS内容管理',
    tableName: 'cms_telemetry_outbox',
    timeColumn: 'created_at',
    defaultDays: 90,
    mode: 'custom',
    run: async (days, batchSize) => {
      if (days <= 0) return 0;
      const rows = await db.execute<{ id: number }>(
        sql`delete from cms_telemetry_outbox where id in (select id from cms_telemetry_outbox where delivered_at is not null and created_at < now()-make_interval(days=>${days}) limit ${batchSize}) returning id`,
      );
      return rows.length;
    },
    previewPending: async (days) => {
      if (days <= 0) return 0;
      const [row] = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from cms_telemetry_outbox where delivered_at is not null and created_at < now()-make_interval(days=>${days})`,
      );
      return row?.count ?? 0;
    },
    description: '仅清理已成功投递记录，待投递和失败事实保留重试。',
  },
];

export const CMS_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── CMS 内容管理 ───────────────────────────────────────────────────────────
  {
    key: 'cms_visit_logs',
    title: 'CMS 访问日志',
    module: 'CMS内容管理',
    tableName: 'cms_visit_logs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '前台页面访问流水，驱动内容热度统计。',
  },
  {
    key: 'cms_search_logs',
    title: 'CMS 搜索日志',
    module: 'CMS内容管理',
    tableName: 'cms_search_logs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '站内搜索关键词流水。',
  },
  {
    key: 'cms_ad_events',
    title: 'CMS 广告事件',
    module: 'CMS内容管理',
    tableName: 'cms_ad_events',
    timeColumn: 'occurred_at',
    defaultDays: 180,
    description: '广告曝光与点击明细。',
  },
  {
    key: 'cms_content_op_logs',
    title: 'CMS 内容操作日志',
    module: 'CMS内容管理',
    tableName: 'cms_content_op_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '内容的编辑 / 审核 / 发布操作留痕。',
  },
  {
    key: 'cms_push_logs',
    title: 'CMS 推送日志',
    module: 'CMS内容管理',
    tableName: 'cms_push_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '向搜索引擎推送 URL 的结果记录。',
  },
  {
    key: 'cms_member_view_history',
    title: 'CMS 会员浏览历史',
    module: 'CMS内容管理',
    tableName: 'cms_member_view_history',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '会员在前台的内容浏览足迹。',
  },
];
