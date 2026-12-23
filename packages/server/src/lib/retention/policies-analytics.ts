import type { RetentionPolicyDefinition } from './types';
import { db } from '../../db';
import {
  analyticsEventRetention,
  analyticsErrorRetention,
  analyticsEventExpiry,
  purgeAnalyticsEvents,
  analyticsReplayRetention,
} from './policies-shared';
import { sql } from 'drizzle-orm';

export const ANALYTICS_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 数据分析 ───────────────────────────────────────────────────────────────
  {
    key: 'user_events',
    title: '行为埋点事件',
    module: '数据分析',
    tableName: 'user_events',
    timeColumn: 'created_at',
    defaultDays: 180,
    perTenant: analyticsEventRetention,
    mode: 'custom',
    run: purgeAnalyticsEvents,
    previewPending: async (days) => {
      const where = await analyticsEventExpiry(days);
      const [row] = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from user_events where ${where}`,
      );
      return row?.count ?? 0;
    },
    description: '原始埋点事件，增长最快的表之一；各租户可在数据分析设置中单独指定保留天数。',
  },
  {
    key: 'analytics_sessions',
    title: '行为会话',
    module: '数据分析',
    tableName: 'analytics_sessions',
    timeColumn: 'started_at',
    defaultDays: 180,
    perTenant: analyticsEventRetention,
    description: '按会话聚合的访问记录，与埋点事件同保留口径。',
  },
  {
    key: 'error_events',
    title: '错误事件（前端 / 服务端异常）',
    module: '数据分析',
    tableName: 'error_events',
    timeColumn: 'created_at',
    defaultDays: 90,
    perTenant: analyticsErrorRetention,
    onDeleted: async () => {
      const { purgeOrphanErrorGroups } = await import('../../services/analytics/analytics-rollup.service');
      await purgeOrphanErrorGroups();
    },
    description:
      '前端错误上报与服务端异常（异常日志）的事件明细，含堆栈与请求快照；各租户可单独指定前端错误保留天数，服务端异常归平台按全局天数清理。清理后同步回收无引用的错误分组。',
  },
  {
    key: 'replay_sessions',
    title: '会话回放',
    module: '数据分析',
    tableName: 'replay_sessions',
    timeColumn: 'started_at',
    defaultDays: 30,
    batchSize: 200,
    perTenant: analyticsReplayRetention,
    description: '会话回放录像（rrweb 分片随会话级联删除）；单行体积大，保留期不宜过长。',
  },
  {
    key: 'replay_click_points',
    title: '回放点击热力',
    module: '数据分析',
    tableName: 'replay_click_points',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '页面点击热力聚合的坐标事实表（与回放会话解耦，回放删除后热力仍可累计分析）。',
  },
  {
    key: 'replay_access_logs',
    title: '回放访问审计',
    module: '数据分析',
    tableName: 'replay_access_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '回放查看行为的合规留痕（谁在什么时候查看了谁的操作录像）。',
  },
  {
    key: 'analytics_event_quality_daily',
    title: '埋点质量日聚合',
    module: '数据分析',
    tableName: 'analytics_event_quality_daily',
    timeColumn: 'stat_date',
    defaultDays: 180,
    description: '随事件采集持续写入的派生聚合，跟随埋点保留口径。',
  },
  {
    key: 'error_alert_logs',
    title: '错误告警日志',
    module: '数据分析',
    tableName: 'error_alert_logs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '前端错误告警规则的触发记录。',
  },
];
