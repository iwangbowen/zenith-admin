import type { RetentionPolicyDefinition } from './types';


export const REPORT_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 报表中心 ───────────────────────────────────────────────────────────────
  {
    key: 'report_dataset_execution_logs',
    title: '数据集执行日志',
    module: '报表中心',
    tableName: 'report_dataset_execution_logs',
    timeColumn: 'executed_at',
    defaultDays: 90,
    description: '数据集取数执行记录。',
  },
  {
    key: 'report_query_cost_logs',
    title: '查询成本日志',
    module: '报表中心',
    tableName: 'report_query_cost_logs',
    timeColumn: 'occurred_at',
    defaultDays: 90,
    description: '报表查询的耗时与扫描量统计。',
  },
  {
    key: 'report_share_access_logs',
    title: '报表分享访问日志',
    module: '报表中心',
    tableName: 'report_share_access_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '公开分享链接的访问记录。',
  },
  {
    key: 'report_dq_runs',
    title: '数据质量运行记录',
    module: '报表中心',
    tableName: 'report_dq_runs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '数据质量规则的巡检运行结果。',
  },
  {
    key: 'report_delivery_runs',
    title: '报表分发运行记录',
    module: '报表中心',
    tableName: 'report_delivery_runs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '报表订阅推送的分发结果。',
  },
  {
    key: 'report_asset_usage_logs',
    title: '报表资产使用日志',
    module: '报表中心',
    tableName: 'report_asset_usage_logs',
    timeColumn: 'occurred_at',
    defaultDays: 180,
    description: '报表资产的引用与访问统计。',
  },
  {
    key: 'report_dq_anomalies',
    title: '数据质量异常明细',
    module: '报表中心',
    tableName: 'report_dq_anomalies',
    timeColumn: 'created_at',
    defaultDays: 365,
    description: '数据质量巡检发现的异常工单，含采样数据快照（单行体积较大）。',
  },
  {
    key: 'report_sla_violations',
    title: '报表 SLA 违约记录',
    module: '报表中心',
    tableName: 'report_sla_violations',
    timeColumn: 'created_at',
    defaultDays: 365,
    description: 'SLA 规则的违约事件与处置留痕。',
  },

];
