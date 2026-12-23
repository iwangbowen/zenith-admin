import type { RetentionPolicyDefinition } from './types';

export const MISC_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 公众号 ─────────────────────────────────────────────────────────────────
  {
    key: 'mp_template_send_logs',
    title: '模板消息发送日志',
    module: '公众号',
    tableName: 'mp_template_send_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '公众号模板消息发送流水。',
  },
  {
    key: 'mp_messages',
    title: '粉丝消息记录',
    module: '公众号',
    tableName: 'mp_messages',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '公众号粉丝收发消息流水（含客服会话消息）。',
  },
  {
    key: 'mp_kf_sessions',
    title: '客服会话',
    module: '公众号',
    tableName: 'mp_kf_sessions',
    timeColumn: 'last_msg_at',
    defaultDays: 365,
    description: '公众号客服会话记录，按最后消息时间裁剪；会话事件（90 天）先行清理，不受级联影响。',
  },
  {
    key: 'mp_kf_session_events',
    title: '客服会话事件',
    module: '公众号',
    tableName: 'mp_kf_session_events',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '公众号客服会话的接入 / 转接 / 关闭事件。',
  },

  // ── 知识中心 ───────────────────────────────────────────────────────────────
  {
    key: 'wiki_search_logs',
    title: '知识检索日志',
    module: '知识中心',
    tableName: 'wiki_search_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '知识中心搜索关键词与点击流水，供无结果关键词分析与运营统计。',
  },
  {
    key: 'wiki_doc_views',
    title: '知识文档浏览流水',
    module: '知识中心',
    tableName: 'wiki_doc_views',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '文档浏览明细，驱动热度榜与最近访问；文档上的累计浏览数不受清理影响。',
  },

  // ── 任务中心 ───────────────────────────────────────────────────────────────
  {
    key: 'async_tasks',
    title: '异步任务记录',
    module: '任务中心',
    tableName: 'async_tasks',
    timeColumn: 'completed_at',
    defaultDays: 30,
    mode: 'custom',
    run: async (days) => {
      const { cleanupAsyncTasks } = await import('../task-center');
      return cleanupAsyncTasks(days);
    },
    previewPending: async (days) => {
      const { countCleanableAsyncTasks } = await import('../task-center');
      return countCleanableAsyncTasks(days);
    },
    description:
      '已结束（成功/失败/已取消）的任务记录，级联清理子项明细；任务类型可在任务中心单独覆盖保留期，本策略作为全局默认值。',
  },
  {
    key: 'export_jobs',
    title: '导出任务记录',
    module: '任务中心',
    tableName: 'export_jobs',
    timeColumn: 'created_at',
    defaultDays: 180,
    mode: 'custom',
    run: async (days, batchSize) => {
      const { purgeExpiredExportJobRecords } = await import('../../services/tasks/export-jobs.service');
      return purgeExpiredExportJobRecords(days, batchSize);
    },
    description:
      '导出任务记录，级联清理下载留痕；导出文件由「导出文件自动清理」任务按 expires_at 提前回收，此处删行时兜底清理残留文件。',
  },
  {
    key: 'upload_sessions',
    title: '分片上传会话',
    module: '任务中心',
    tableName: 'upload_sessions',
    timeColumn: 'created_at',
    defaultDays: 1,
    mode: 'custom',
    run: async (days) => {
      const { cleanupStaleUploadSessions } = await import('../../services/files/upload-sessions.service');
      const result = await cleanupStaleUploadSessions(days * 24);
      return result.staleSessions;
    },
    description: '超时未完成的分片上传会话；清理时中止云端 multipart、删除临时分片与孤儿目录，级联清理分片记录。',
  },
  {
    key: 'short_link_clicks',
    title: '短链点击明细',
    module: '短链服务',
    tableName: 'short_link_clicks',
    timeColumn: 'clicked_at',
    defaultDays: 180,
    description:
      '短链访问的原始点击明细；日粒度趋势已由「短链访问日聚合」任务物化到 short_link_daily_stats，超期明细可安全清理（清理后统计详情中的设备/地域/来源分布仅覆盖保留窗口）。',
  },
  {
    key: 'iot_telemetry',
    title: 'IoT 遥测数据',
    module: 'IoT 设备',
    tableName: 'iot_telemetry',
    timeColumn: 'reported_at',
    defaultDays: 30,
    mode: 'custom',
    run: async (days) => {
      const { dropExpiredIotTelemetryPartitions } = await import('../../services/iot/iot-partitions.service');
      return dropExpiredIotTelemetryPartitions(days);
    },
    previewPending: async (days) => {
      const { countExpiredIotTelemetryRows } = await import('../../services/iot/iot-partitions.service');
      return countExpiredIotTelemetryRows(days);
    },
    description:
      'IoT 设备上报的原始遥测点位，按 reported_at 日分区存储；清理按「上界早于截止时刻」的分区整表 DROP（秒级、零膨胀），因此实际保留范围会多出不足一天的尾巴。近 24h 图表查明细，长窗口图表与仪表盘读小时聚合表，最新值快照在设备影子，均不受影响。',
  },
  {
    key: 'iot_telemetry_hourly',
    title: 'IoT 遥测小时聚合',
    module: 'IoT 设备',
    tableName: 'iot_telemetry_hourly',
    timeColumn: 'bucket',
    defaultDays: 365,
    description:
      'IoT 数值遥测的小时聚合（min/max/avg/last），长窗口图表与仪表盘数据源；聚合粒度已不可再生成明细，保留期应长于明细表。',
  },
  {
    key: 'iot_online_snapshots',
    title: 'IoT 在线率采样',
    module: 'IoT 设备',
    tableName: 'iot_online_snapshots',
    timeColumn: 'sampled_at',
    defaultDays: 90,
    description: 'IoT 设备在线率分钟级采样（仪表盘在线趋势）；仪表盘仅查询近 24 小时窗口，超期数据可安全清理。',
  },
  {
    key: 'iot_device_events',
    title: 'IoT 设备事件流',
    module: 'IoT 设备',
    tableName: 'iot_device_events',
    timeColumn: 'reported_at',
    defaultDays: 180,
    description:
      'IoT 设备生命周期事件（上下线/激活/重置密钥）与物模型事件的追加型日志；告警记录独立保存，超期事件可安全清理。',
  },
  {
    key: 'iot_automation_runs',
    title: 'IoT 场景联动执行记录',
    module: 'IoT 设备',
    tableName: 'iot_automation_runs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description:
      'IoT 场景联动的执行留痕（触发上下文与动作结果）；联动列表的近 24h 触发计数只查最近窗口，超期记录可安全清理。',
  },
  {
    key: 'iot_forward_logs',
    title: 'IoT 数据流转投递日志',
    module: 'IoT 设备',
    tableName: 'iot_forward_logs',
    timeColumn: 'created_at',
    defaultDays: 30,
    description:
      'IoT 数据流转的逐条投递留痕（载荷/响应码/耗时）；规则列表的近 24h 投递数只查最近窗口，超期日志可安全清理。',
  },
  {
    key: 'iot_device_logs',
    title: 'IoT 设备运行日志',
    module: 'IoT 设备',
    tableName: 'iot_device_logs',
    timeColumn: 'reported_at',
    defaultDays: 30,
    description: 'IoT 设备上报的运行日志（调试/诊断用途）；追加型高频写入，超期日志可安全清理。',
  },
  {
    key: 'iot_schedule_runs',
    title: 'IoT 计划任务执行记录',
    module: 'IoT 设备',
    tableName: 'iot_schedule_runs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description:
      'IoT 设备计划任务的执行留痕（目标数/成功失败/错误明细）；计划列表的近 24h 执行计数只查最近窗口，超期记录可安全清理。',
  },
];
