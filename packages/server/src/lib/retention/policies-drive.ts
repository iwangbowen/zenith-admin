import type { RetentionPolicyDefinition } from './types';
import { db } from '../../db';
import { sql } from 'drizzle-orm';

export const DRIVE_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 企业网盘 ───────────────────────────────────────────────────────────────
  {
    key: 'drive_activities',
    title: '网盘文件动态',
    module: '企业网盘',
    tableName: 'drive_activities',
    timeColumn: 'created_at',
    defaultDays: 180,
    mode: 'custom',
    run: async (days) =>
      (await import('../../services/drive/drive-partitions.service')).cleanDriveLogPartitions('drive_activities', days),
    previewPending: async (days) =>
      (await import('../../services/drive/drive-partitions.service')).cleanDriveLogPartitions(
        'drive_activities',
        days,
        true,
      ),
    description:
      '网盘上传 / 下载 / 预览 / 分享 / 授权等文件级动态（含外链匿名访问）；管理端审计与文件「动态」面板的数据源，超期记录可安全清理。',
  },
  {
    key: 'drive_share_access_logs',
    title: '网盘外链访问日志',
    module: '企业网盘',
    tableName: 'drive_share_access_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    mode: 'custom',
    run: async (days) =>
      (await import('../../services/drive/drive-partitions.service')).cleanDriveLogPartitions(
        'drive_share_access_logs',
        days,
      ),
    previewPending: async (days) =>
      (await import('../../services/drive/drive-partitions.service')).cleanDriveLogPartitions(
        'drive_share_access_logs',
        days,
        true,
      ),
    description:
      '外链匿名访问留痕（含密码错误 / 过期等被拒绝的尝试）；外链的累计访问次数存于外链行本身，不受清理影响。',
  },
  {
    key: 'drive_nodes',
    title: '网盘回收站到期清理',
    module: '企业网盘',
    tableName: 'drive_nodes',
    timeColumn: 'deleted_at',
    defaultDays: 30,
    mode: 'custom',
    run: async (days) => {
      const { purgeExpiredRecycleNodes } = await import('../../services/drive/drive-nodes.service');
      return purgeExpiredRecycleNodes(days);
    },
    previewPending: async (days) => {
      const { countExpiredRecycleNodes } = await import('../../services/drive/drive-nodes.service');
      return countExpiredRecycleNodes(days);
    },
    description:
      '回收站中删除时间早于保留期的项目彻底删除：删除节点、版本、授权与外链，释放空间配额并回收无引用的存储对象。天数与「网盘设置 → 回收站保留天数」独立维护，以本策略为准。',
  },
  {
    key: 'event_outbox',
    title: '领域事件事实',
    module: '系统管理',
    tableName: 'event_outbox',
    timeColumn: 'occurred_at',
    defaultDays: 365,
    mode: 'custom',
    run: async (days, batchSize) => {
      const rows = await db.execute<{ id: number }>(sql`delete from event_outbox where id in (
        select e.id from event_outbox e where e.occurred_at < now()-make_interval(days=>${days})
          and not exists (select 1 from event_consumer_deliveries d where d.event_id=e.id and d.status not in ('succeeded','skipped'))
        order by e.id limit ${batchSize} for update of e skip locked
      ) returning id`);
      return rows.length;
    },
    previewPending: async (days) =>
      Number(
        (
          await db.execute<{ count: number }>(sql`select count(*)::int count from event_outbox e
      where e.occurred_at < now()-make_interval(days=>${days})
        and not exists (select 1 from event_consumer_deliveries d where d.event_id=e.id and d.status not in ('succeeded','skipped'))`)
        )[0]?.count ?? 0,
      ),
    description: '跨域事件不可变事实；仅当全部消费者终结后按保留期删除，未完成或死信事件永久保留到人工处置。',
  },
  {
    key: 'event_consumer_deliveries',
    title: '领域事件消费者回执',
    module: '系统管理',
    tableName: 'event_consumer_deliveries',
    timeColumn: 'run_at',
    defaultDays: 180,
    mode: 'custom',
    run: async (days, batchSize) => {
      const rows = await db.execute<{ id: number }>(sql`delete from event_consumer_deliveries where id in (
        select id from event_consumer_deliveries where run_at < now()-make_interval(days=>${days}) and status in ('succeeded','skipped')
        order by id limit ${batchSize} for update skip locked
      ) returning id`);
      return rows.length;
    },
    previewPending: async (days) =>
      Number(
        (
          await db.execute<{ count: number }>(sql`select count(*)::int count from event_consumer_deliveries
      where run_at < now()-make_interval(days=>${days}) and status in ('succeeded','skipped')`)
        )[0]?.count ?? 0,
      ),
    description:
      '消费者当前进度与失败状态；只清理 succeeded/skipped，pending/running/retrying/dead 保留到完成或人工处置。',
  },
  {
    key: 'event_consumer_attempts',
    title: '领域事件消费者尝试历史',
    module: '系统管理',
    tableName: 'event_consumer_attempts',
    timeColumn: 'started_at',
    defaultDays: 90,
    mode: 'custom',
    run: async (days, batchSize) => {
      const rows = await db.execute<{ id: number }>(sql`delete from event_consumer_attempts a where a.id in (
        select a.id from event_consumer_attempts a join event_consumer_deliveries d on d.id=a.delivery_id
        where a.started_at < now()-make_interval(days=>${days}) and d.status in ('succeeded','skipped')
        order by a.id limit ${batchSize} for update of a skip locked
      ) returning a.id`);
      return rows.length;
    },
    previewPending: async (days) =>
      Number(
        (
          await db.execute<{ count: number }>(sql`select count(*)::int count from event_consumer_attempts a
      join event_consumer_deliveries d on d.id=a.delivery_id
      where a.started_at < now()-make_interval(days=>${days}) and d.status in ('succeeded','skipped')`)
        )[0]?.count ?? 0,
      ),
    description: '消费者尝试和错误诊断历史；只随已完成回执清理，未解决失败的尝试证据保留。',
  },
];
