import { keepPreviousData, type QueryClient } from '@tanstack/react-query';
import type { QueryOf } from '@zenith/shared/core';
import { systemSchedulerContract } from '@zenith/shared/platform';
import { contractKey, useApiMutation, useApiQuery } from '@/lib/contract-query';
import { jobMonitorKeys } from './job-monitor';

export type SystemSchedulerRunListParams = NonNullable<QueryOf<typeof systemSchedulerContract.runs>>;

export type SystemSchedulerNodeListParams = NonNullable<QueryOf<typeof systemSchedulerContract.nodes>>;

export const systemSchedulerKeys = {
  tasks: contractKey(systemSchedulerContract.tasks),
  runs: contractKey(systemSchedulerContract.runs),
  runList: (params: SystemSchedulerRunListParams) => contractKey(systemSchedulerContract.runs, { query: params }),
  /** 全部运行日志详情的公共前缀 */
  runDetails: contractKey(systemSchedulerContract.runDetail),
  runDetail: (id: number) => contractKey(systemSchedulerContract.runDetail, { params: { id } }),
  nodes: contractKey(systemSchedulerContract.nodes),
  nodeList: (params: SystemSchedulerNodeListParams) => contractKey(systemSchedulerContract.nodes, { query: params }),
  runtime: contractKey(systemSchedulerContract.runtime),
};

export function useSystemSchedulerTasks() {
  return useApiQuery(systemSchedulerContract.tasks);
}

export function useSystemSchedulerRuns(params: SystemSchedulerRunListParams, enabled = true) {
  return useApiQuery(systemSchedulerContract.runs, { query: params }, { enabled, placeholderData: keepPreviousData });
}

export function useSystemSchedulerRunDetail(id: number | undefined, enabled = true) {
  return useApiQuery(
    systemSchedulerContract.runDetail,
    { params: { id: id ?? 0 } },
    { enabled: enabled && id !== undefined },
  );
}

export function useSystemSchedulerNodes(params: SystemSchedulerNodeListParams, enabled = true) {
  return useApiQuery(systemSchedulerContract.nodes, { query: params }, { enabled, placeholderData: keepPreviousData });
}

export function useSystemSchedulerRuntime(enabled = true, refetchInterval: number | false = false) {
  return useApiQuery(systemSchedulerContract.runtime, undefined, { enabled, refetchInterval });
}

function invalidateQueueControl(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: systemSchedulerKeys.runtime });
  void qc.invalidateQueries({ queryKey: systemSchedulerKeys.tasks });
  void qc.invalidateQueries({ queryKey: jobMonitorKeys.overview });
}

export function usePauseSystemQueue() {
  return useApiMutation(systemSchedulerContract.pauseQueue, {
    invalidate: (qc) => invalidateQueueControl(qc),
  });
}

export function useResumeSystemQueue() {
  return useApiMutation(systemSchedulerContract.resumeQueue, {
    invalidate: (qc) => invalidateQueueControl(qc),
  });
}

export function useRedriveSystemQueue() {
  return useApiMutation(systemSchedulerContract.redriveQueue, {
    invalidate: (qc) => invalidateQueueControl(qc),
  });
}

/** 手动执行新增一条运行日志并改写任务行的最近运行状态；节点清单是心跳数据，与此无关 */
export function invalidateSchedulerAfterRun(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: systemSchedulerKeys.tasks });
  void qc.invalidateQueries({ queryKey: systemSchedulerKeys.runs });
}

export function useRunSystemSchedulerTask() {
  return useApiMutation(systemSchedulerContract.runTask, { invalidate: invalidateSchedulerAfterRun });
}

/** 任务配置（启用 / 告警渠道 / 超时）只体现在任务行上，运行日志与节点不变 */
export function useSaveSystemSchedulerTaskConfig() {
  return useApiMutation(systemSchedulerContract.updateTaskConfig, {
    invalidate: (qc) => void qc.invalidateQueries({ queryKey: systemSchedulerKeys.tasks }),
  });
}

/** 确认告警写在运行记录上（alertAck*），运行列表的告警筛选列、该条详情与任务行的 alertCount 都会变化 */
export function useAcknowledgeSystemSchedulerAlert() {
  return useApiMutation(systemSchedulerContract.acknowledgeAlert, {
    invalidate: (qc, _output, { params }) => {
      void qc.invalidateQueries({ queryKey: systemSchedulerKeys.runs });
      void qc.invalidateQueries({ queryKey: systemSchedulerKeys.runDetail(params.id) });
      void qc.invalidateQueries({ queryKey: systemSchedulerKeys.tasks });
    },
  });
}

/** 清理会改变任务累计次数、告警数和最近日志；列表回源，未挂载的日志详情缓存移除。 */
export function useCleanupSystemSchedulerRuns() {
  return useApiMutation(systemSchedulerContract.cleanupRuns, {
    invalidate: (qc) => {
      void qc.invalidateQueries({ queryKey: systemSchedulerKeys.runs });
      void qc.invalidateQueries({ queryKey: systemSchedulerKeys.tasks });
      qc.removeQueries({ queryKey: systemSchedulerKeys.runDetails, type: 'inactive' });
    },
  });
}
