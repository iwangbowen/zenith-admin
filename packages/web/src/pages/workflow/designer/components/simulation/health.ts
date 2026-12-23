/** 本地健康检查与路径/节点键解析（原 WorkflowSimulationDrawer.tsx 内嵌）。 */
import type {
  WorkflowFlowData,
  WorkflowSimulationHealthIssue,
  WorkflowSimulationResult,
} from '@zenith/shared/workflow';
import type { FlowNode } from '../../types';

export function buildLocalHealthIssues(flowData: WorkflowFlowData): WorkflowSimulationHealthIssue[] {
  const issues: WorkflowSimulationHealthIssue[] = [];
  const nodeById = new Map(flowData.nodes.map((node) => [node.id, node.data]));
  const inCount = new Map<string, number>();
  const outCount = new Map<string, number>();

  for (const edge of flowData.edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
      issues.push({
        level: 'error',
        scope: 'edge',
        edgeId: edge.id,
        message: '连线引用了不存在的节点',
        suggestion: '请删除异常连线后重新连接',
      });
      continue;
    }
    outCount.set(edge.source, (outCount.get(edge.source) ?? 0) + 1);
    inCount.set(edge.target, (inCount.get(edge.target) ?? 0) + 1);
  }

  if (!flowData.nodes.some((node) => node.data.type === 'start')) {
    issues.push({
      level: 'error',
      scope: 'flow',
      message: '流程缺少发起节点',
      suggestion: '请保留一个发起人节点作为入口',
    });
  }
  if (!flowData.nodes.some((node) => node.data.type === 'end')) {
    issues.push({
      level: 'warning',
      scope: 'flow',
      message: '流程缺少结束节点',
      suggestion: '建议补充结束节点，便于判断流程完成',
    });
  }

  for (const node of flowData.nodes) {
    if (node.data.type !== 'start' && (inCount.get(node.id) ?? 0) === 0) {
      issues.push({
        level: node.data.type === 'end' ? 'warning' : 'error',
        scope: 'node',
        nodeKey: node.data.key,
        message: `${node.data.label || node.data.key} 没有上游连线`,
        suggestion: '请确认该节点是否应接入主流程',
      });
    }
    if (node.data.type !== 'end' && (outCount.get(node.id) ?? 0) === 0) {
      issues.push({
        level: node.data.type === 'start' ? 'error' : 'warning',
        scope: 'node',
        nodeKey: node.data.key,
        message: `${node.data.label || node.data.key} 没有下游连线`,
        suggestion: '请为该节点连接下一步',
      });
    }
  }
  return issues;
}

export function nodeLabel(flowData: WorkflowFlowData, key?: string): string {
  if (!key) return '-';
  return flowData.nodes.find((node) => node.data.key === key)?.data.label ?? key;
}

export function nodeTypeCanDecide(item: WorkflowSimulationResult['timeline'][number] | null | undefined): boolean {
  return !!item && ['approve', 'handler'].includes(String(item.nodeType));
}

export function uniquePath(result: WorkflowSimulationResult | null): string[] {
  return result?.pathSignature?.length ? result.pathSignature : (result?.timeline.map((item) => item.nodeKey) ?? []);
}

export function pathText(result: WorkflowSimulationResult | null, flowData: WorkflowFlowData): string {
  const keys = uniquePath(result);
  return keys.length ? keys.map((key) => nodeLabel(flowData, key)).join(' -> ') : '暂无路径';
}

export function uniqueKeys(...keys: Array<string | null | undefined>): string[] {
  return [...new Set(keys.filter((key): key is string => !!key))];
}

export function runtimeNodeKey(node: FlowNode): string {
  if (node.type === 'initiator') return 'start';
  return node.key ?? node.id;
}

export function flowDataEntryKeys(node: FlowNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'initiator') return ['start'];
  return uniqueKeys(node.key, node.id, node.branches?.length ? `fork-${node.id}` : undefined);
}

export function branchGatewayKeys(node: FlowNode): string[] {
  return uniqueKeys(node.key, node.id, `fork-${node.id}`);
}
