import type { RetentionPolicyDefinition } from './types';

export const WORKFLOW_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 工作流 ─────────────────────────────────────────────────────────────────
  {
    key: 'workflow_engine_health_snapshots',
    title: '流程引擎健康快照',
    module: '工作流',
    tableName: 'workflow_engine_health_snapshots',
    timeColumn: 'created_at',
    defaultDays: 7,
    description: '每 5 分钟采集的引擎健康快照，驱动健康趋势图。',
  },
  {
    key: 'workflow_compensation_logs',
    title: '流程补偿日志',
    module: '工作流',
    tableName: 'workflow_compensation_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '流程节点补偿动作的执行记录。',
  },
  {
    key: 'workflow_connector_invocations',
    title: '流程连接器调用记录',
    module: '工作流',
    tableName: 'workflow_connector_invocations',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '连接器（外呼 HTTP）的调用留痕，含耗时、状态码与错误信息。',
  },
  {
    key: 'workflow_tokens',
    title: '流程执行 Token',
    module: '工作流',
    tableName: 'workflow_tokens',
    timeColumn: 'created_at',
    defaultDays: 90,
    mode: 'custom',
    run: async (days, batchSize) => {
      const { cleanupTerminalInstanceTokens } = await import('../../services/workflow/workflow-engine-ops.service');
      return cleanupTerminalInstanceTokens(days, batchSize);
    },
    previewPending: async (days) => {
      const { countTerminalInstanceTokens } = await import('../../services/workflow/workflow-engine-ops.service');
      return countTerminalInstanceTokens(days);
    },
    description:
      '流程实例的分支执行 Token；仅清理终态（通过/驳回/撤回/取消）超过保留期实例的 token，运行中实例不受影响。',
  },

  // ── 规则中心 ───────────────────────────────────────────────────────────────
  {
    key: 'rule_executions',
    title: '规则执行记录',
    module: '规则中心',
    tableName: 'rule_executions',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '决策表 / 决策流 / 评分卡 / 名单命中的统一执行流水。',
  },
];
