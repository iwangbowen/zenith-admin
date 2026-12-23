import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import {
  Button,
  Col,
  Descriptions,
  Empty,
  Form,
  Input,
  JsonViewer,
  Modal,
  Popconfirm,
  Radio,
  RadioGroup,
  Row,
  SideSheet,
  Skeleton,
  Space,
  Tabs,
  TabPane,
  Tag,
  Timeline,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ChevronsDownUp, ChevronsUpDown, Download } from 'lucide-react';
import {
  WORKFLOW_JOB_TYPES,
  WORKFLOW_JOB_TYPE_LABELS,
  WORKFLOW_JOB_TYPE_OPTIONS,
  workflowEngineContract,
  type WorkflowJob,
  type WorkflowJobClusterDimension,
  type WorkflowJobExecution,
  type WorkflowJobStatus,
  type WorkflowJobSummaryItem,
  type WorkflowJobType,
} from '@zenith/shared/workflow';
import { WORKFLOW_JOB_STATUS_META as JOB_STATUS_META } from './constants';
import { api } from '@/lib/contract-query';
import { downloadBlob } from '@/utils/download';
import { formatDateTime } from '@/utils/date';
import { formatDurationMs } from '@/utils/format';
import { confirmDanger } from '@/utils/confirm';
import {
  dateTimeColumn,
  overflowTagColumn,
  renderEllipsis,
  EMPTY_PLACEHOLDER,
  useServerTableSort,
} from '@/utils/table-columns';
import { ListSearchToolbar, listTableProps, useRowSelection } from '@/components/list-page';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { compactParams } from '@/lib/query';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useTreeExpansion } from '@/hooks/useTreeExpansion';
import {
  type FailureCluster,
  type FailureClusterJob,
  useBatchRetryWorkflowJobs,
  useBatchSkipWorkflowJobs,
  useRetryWorkflowJob,
  useSkipWorkflowJob,
  useWorkflowJobChain,
  useWorkflowJobDetail,
  useWorkflowJobFailureClusters,
  useWorkflowJobList,
  useWorkflowJobReplayDead,
  useWorkflowJobReplayPreview,
  useWorkflowJobRuntimeStatus,
  useWorkflowJobSummary,
  workflowMonitorKeys,
} from '@/hooks/queries/workflow-monitor';
import { RefreshButton } from '@/components/toolbar-controls';
import { KeywordInput, StatusSelect } from '@/components/search-filters';
// 本页无图表，直接引具体文件，避免桶文件带入 vchart
import { StatCard, StatGrid, StatGridSkeleton } from '@/components/charts/StatCard';
import { useFilterQuery } from '@/hooks/useFilterQuery';

type TagColor = 'amber' | 'blue' | 'cyan' | 'green' | 'grey' | 'orange' | 'red' | 'violet';

const JOB_TYPE_COLORS: Partial<Record<WorkflowJobType, TagColor>> = {
  delay_wake: 'cyan',
  task_timeout: 'amber',
  trigger_dispatch: 'blue',
  external_dispatch: 'violet',
  subprocess_spawn: 'green',
  subprocess_join: 'green',
  node_listener_delivery: 'orange',
  automation_action: 'blue',
  schedule_launch: 'cyan',
  webhook_delivery: 'orange',
  compensation_action: 'red',
};
const JOB_TYPE_META = Object.fromEntries(
  WORKFLOW_JOB_TYPES.map((value) => [
    value,
    { text: WORKFLOW_JOB_TYPE_LABELS[value], color: JOB_TYPE_COLORS[value] ?? 'blue' },
  ]),
) as Record<WorkflowJobType, { text: string; color: TagColor }>;
const JOB_TYPES = [...WORKFLOW_JOB_TYPES];
const JOB_TYPE_OPTIONS = WORKFLOW_JOB_TYPE_OPTIONS;

interface JobSearchParams {
  status: WorkflowJobStatus | undefined;
  keyword: string;
}
const JOB_SEARCH_DEFAULTS: JobSearchParams = { status: undefined, keyword: '' };

type ClusterDimension = WorkflowJobClusterDimension;
interface ReplayFilterState {
  status: 'dead' | 'failed';
  jobType?: WorkflowJobType;
  instanceId?: number;
  correlationId?: string;
  reasonKeyword?: string;
  olderThanMinutes?: number;
  ratePerSecond: number;
  limit: number;
}
const CLUSTER_DIM_OPTIONS: Array<{ value: ClusterDimension; label: string }> = [
  { value: 'reason', label: '错误原因' },
  { value: 'jobType', label: '作业类型' },
  { value: 'instance', label: '实例' },
  { value: 'trace', label: 'TraceId' },
];
const REPLAY_STATUS_OPTIONS = [
  { value: 'dead', label: '死信 (dead)' },
  { value: 'failed', label: '失败 (failed)' },
];

const EXEC_STATUS_META: Record<WorkflowJobExecution['status'], { text: string; color: TagColor }> = {
  running: { text: '执行中', color: 'blue' },
  succeeded: { text: '成功', color: 'green' },
  failed: { text: '失败', color: 'red' },
  skipped: { text: '已跳过', color: 'grey' },
  canceled: { text: '已取消', color: 'grey' },
};

const EXEC_TIMELINE_TYPE: Record<WorkflowJobExecution['status'], 'ongoing' | 'success' | 'error' | 'default'> = {
  running: 'ongoing',
  succeeded: 'success',
  failed: 'error',
  skipped: 'default',
  canceled: 'default',
};

/** 执行记录时间线：按尝试次序升序，请求/响应/错误仅在有值时内联 */
function renderExecutionTimeline(executions: WorkflowJobExecution[]) {
  const sorted = [...executions].sort((a, b) => a.generation - b.generation || a.attempt - b.attempt);
  return (
    <Timeline>
      {sorted.map((ex) => {
        const m = EXEC_STATUS_META[ex.status];
        return (
          <Timeline.Item
            key={ex.id}
            type={EXEC_TIMELINE_TYPE[ex.status] ?? 'default'}
            time={ex.finishedAt ?? ex.createdAt}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Typography.Text strong size="small">
                第 {ex.generation} 轮 / 第 {ex.attempt} 次
              </Typography.Text>
              <Tag size="small" color={m?.color ?? 'grey'}>
                {m?.text ?? ex.status}
              </Tag>
              {ex.durationMs != null && (
                <Typography.Text size="small" type="tertiary">
                  {ex.durationMs}ms
                </Typography.Text>
              )}
            </div>
            {ex.requestUrl && (
              <Typography.Text
                size="small"
                type="tertiary"
                ellipsis={{ showTooltip: true }}
                style={{ display: 'block', maxWidth: 560, marginTop: 2 }}
              >
                {ex.requestMethod ? `${ex.requestMethod} ` : ''}
                {ex.requestUrl}
                {ex.responseStatus != null ? ` → ${ex.responseStatus}` : ''}
              </Typography.Text>
            )}
            {ex.errorMessage && (
              <Typography.Paragraph size="small" type="danger" style={{ margin: '2px 0 0', wordBreak: 'break-all' }}>
                {ex.errorMessage}
              </Typography.Paragraph>
            )}
          </Timeline.Item>
        );
      })}
    </Timeline>
  );
}

const JOB_STATUS_OPTIONS = (Object.keys(JOB_STATUS_META) as WorkflowJobStatus[]).map((value) => ({
  value,
  label: JOB_STATUS_META[value].text,
}));

const EMPTY_SUMMARY = (jobType: WorkflowJobType): WorkflowJobSummaryItem => ({
  jobType,
  total: 0,
  pending: 0,
  running: 0,
  paused: 0,
  succeeded: 0,
  failed: 0,
  dead: 0,
  canceled: 0,
});

/**
 * 失败聚类树形行：簇为父行、成员作业为子行（Semi Table 树形数据展示）。
 * 时间与错误拍平到行上，供 dateTimeColumn 等工厂列直接按 dataIndex 读取。
 */
interface ClusterTreeRow {
  id: string;
  kind: 'cluster' | 'job';
  cluster: FailureCluster | null;
  job: FailureClusterJob | null;
  failedAt: string | null;
  lastError: string | null;
  children?: ClusterTreeRow[];
}

/** 「全部展开」只收集有子行的簇行 key */
function collectClusterRowKeys(rows: readonly ClusterTreeRow[]): string[] {
  return rows.filter((r) => (r.children?.length ?? 0) > 0).map((r) => r.id);
}

/** 加载中的稳定空引用：避免每次渲染新建数组导致树形数据与展开态反复重算 */
const EMPTY_FAILURE_CLUSTERS: FailureCluster[] = [];

function renderStatusTag(status: WorkflowJobStatus) {
  const meta = JOB_STATUS_META[status];
  return (
    <Tag color={meta?.color ?? 'grey'} size="small">
      {meta?.text ?? status}
    </Tag>
  );
}

/** 从 payload 中提取最能区分同类型作业的摘要（如 Webhook / 节点监听的事件类型） */
function jobSummaryText(record: WorkflowJob): string {
  const p = (record.payload ?? {}) as Record<string, unknown>;
  const event = p.event as Record<string, unknown> | undefined;
  switch (record.jobType) {
    case 'webhook_delivery': {
      const sub = p.subscriptionId != null ? `#${p.subscriptionId} ` : '';
      return `${sub}${(event?.type as string) ?? ''}`.trim() || EMPTY_PLACEHOLDER;
    }
    case 'trigger_dispatch':
      return p.kind != null ? `kind=${p.kind}` : (record.nodeKey ?? EMPTY_PLACEHOLDER);
    case 'external_dispatch': {
      const method = p.method != null ? `${p.method} ` : '';
      const endpoint = (p.endpoint as string) ?? '';
      return `${method}${endpoint}`.trim() || (record.nodeKey ?? EMPTY_PLACEHOLDER);
    }
    case 'subprocess_join':
      return p.childInstanceId != null ? `child #${p.childInstanceId}` : EMPTY_PLACEHOLDER;
    case 'subprocess_spawn':
      return p.childDefinitionId != null ? `def #${p.childDefinitionId}` : (record.nodeKey ?? EMPTY_PLACEHOLDER);
    default:
      return record.nodeKey ?? EMPTY_PLACEHOLDER;
  }
}

// ───────────────────────── 单作业类型明细面板 ─────────────────────────

interface JobTypePanelProps {
  jobType?: WorkflowJobType;
  summary: WorkflowJobSummaryItem;
  /** 汇总首载中：用骨架替代尚未返回的统计数字 */
  summaryLoading?: boolean;
  onMutated: () => void;
  /** 运行状态栏「死信」下钻信号：值变化时打开失败聚类弹窗 */
  clustersSignal?: number;
  initialStatus?: WorkflowJobStatus;
}

function JobTypePanel({
  jobType,
  summary,
  summaryLoading = false,
  onMutated,
  clustersSignal,
  initialStatus,
}: JobTypePanelProps) {
  const { hasPermission } = usePermission();
  const canOperate = hasPermission('workflow:engine:operate');

  const [detailId, setDetailId] = useState<number | undefined>();
  const [detailVisible, setDetailVisible] = useState(false);
  useListDeepLink(['jobId'], (params) => {
    const id = Number(params.jobId);
    if (id > 0) {
      setDetailId(id);
      setDetailVisible(true);
    }
  });
  const detailQuery = useWorkflowJobDetail(detailId, detailVisible);
  const detail = detailQuery.data ?? null;
  const detailLoading = detailQuery.isFetching;
  const [execView, setExecView] = useState<'timeline' | 'table'>('timeline');
  const {
    selectedRowKeys,
    clear: clearSelection,
    rowSelection,
  } = useRowSelection<number, WorkflowJob>({
    extra: {
      getCheckboxProps: (record: WorkflowJob) => ({
        disabled: record.status === 'succeeded',
      }),
    },
  });
  const {
    page,
    pageSize,
    setPage,
    buildPagination,
    draftParams,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<JobSearchParams>({
    urlKey: 'workflowJobs',
    defaults: JOB_SEARCH_DEFAULTS,
    listKey: workflowMonitorKeys.jobLists,
    onSearch: clearSelection,
    onReset: clearSelection,
  });
  useEffect(() => {
    if (initialStatus !== undefined) applySearch({ ...JOB_SEARCH_DEFAULTS, status: initialStatus });
  }, [initialStatus, applySearch]);
  // 已提交筛选 → 契约查询参数：只映射一次
  const { sort, sortColumn, changeSort } = useServerTableSort(['createdAt'] as const, { urlKey: 'workflowJobs' });
  const filterQuery = useFilterQuery({
    status: submittedParams.status,
    keyword: submittedParams.keyword.trim(),
  });

  const listQuery = useWorkflowJobList({ page, pageSize, jobType, ...filterQuery, ...sort });
  const [clustersOpen, setClustersOpen] = useState(false);
  const [clusterDim, setClusterDim] = useState<ClusterDimension>('reason');
  const clustersQuery = useWorkflowJobFailureClusters(clusterDim, clustersOpen);
  const clusters = clustersQuery.data ?? EMPTY_FAILURE_CLUSTERS;
  const [replayOpen, setReplayOpen] = useState(false);
  const [replayPreview, setReplayPreview] = useState<number | null>(null);
  const [previewToken, setPreviewToken] = useState<string>();
  const [replayReason, setReplayReason] = useState('');
  const [replayFilter, setReplayFilter] = useState<ReplayFilterState>({
    status: 'dead',
    jobType,
    ratePerSecond: 20,
    limit: 500,
  });
  const [replayFormKey, setReplayFormKey] = useState(0);
  const replayPreviewMutation = useWorkflowJobReplayPreview();
  const replayMutation = useWorkflowJobReplayDead();
  const batchRetryMutation = useBatchRetryWorkflowJobs();
  const batchSkipMutation = useBatchSkipWorkflowJobs();
  const retryMutation = useRetryWorkflowJob();
  const skipMutation = useSkipWorkflowJob();
  const actingId = retryMutation.isPending
    ? (retryMutation.variables?.params.id ?? null)
    : skipMutation.isPending
      ? (skipMutation.variables?.params.id ?? null)
      : null;

  const openClusters = (dim: ClusterDimension = clusterDim) => {
    setClusterDim(dim);
    setClustersOpen(true);
  };

  // 信号是跨面板存活的计数器：挂载时视当前值为已消费，只响应挂载后的新信号。
  // 否则关掉弹窗后切换作业类型 Tab，新面板挂载会把旧信号再消费一次，弹窗凭空复现
  const consumedClustersSignal = useRef(clustersSignal);
  useEffect(() => {
    if (clustersSignal !== undefined && clustersSignal !== consumedClustersSignal.current) {
      consumedClustersSignal.current = clustersSignal;
      setClustersOpen(true);
    }
  }, [clustersSignal]);

  const openReplay = (prefill?: Partial<ReplayFilterState>) => {
    setReplayFilter({ status: 'dead', jobType, ratePerSecond: 20, limit: 500, ...prefill });
    setReplayPreview(null);
    setReplayFormKey((k) => k + 1);
    setReplayOpen(true);
  };

  const replayCluster = (c: FailureCluster) => {
    const prefill: Partial<ReplayFilterState> =
      c.dimension === 'jobType'
        ? {
            jobType: c.key as WorkflowJobType,
            reasonKeyword: undefined,
            instanceId: undefined,
            correlationId: undefined,
          }
        : c.dimension === 'instance'
          ? {
              instanceId: c.instanceId ?? undefined,
              jobType: undefined,
              reasonKeyword: undefined,
              correlationId: undefined,
            }
          : c.dimension === 'trace'
            ? {
                correlationId: c.correlationId ?? undefined,
                jobType: undefined,
                reasonKeyword: undefined,
                instanceId: undefined,
              }
            : {
                reasonKeyword: c.reasonKeyword ?? undefined,
                jobType: undefined,
                instanceId: undefined,
                correlationId: undefined,
              };
    setClustersOpen(false);
    openReplay(prefill);
  };

  // 重放筛选 → 请求体：空白关键字 / 未选维度一律丢弃，预览与执行共用同一份映射
  const buildReplayBody = (f: ReplayFilterState) => ({
    status: f.status,
    ...compactParams({
      jobType: f.jobType,
      instanceId: f.instanceId,
      correlationId: f.correlationId?.trim(),
      reasonKeyword: f.reasonKeyword?.trim(),
      olderThanMinutes: f.olderThanMinutes,
    }),
  });

  const doPreview = async () => {
    const result = await replayPreviewMutation.mutateAsync({ body: buildReplayBody(replayFilter) });
    setReplayPreview(result.matched);
    setPreviewToken(result.previewToken);
  };

  const doReplay = async () => {
    if (!previewToken || !replayReason.trim()) return;
    const result = await replayMutation.mutateAsync({
      body: {
        ...buildReplayBody(replayFilter),
        previewToken,
        reason: replayReason,
        ratePerSecond: replayFilter.ratePerSecond,
        limit: replayFilter.limit,
      },
    });
    Toast.success(`已重放 ${result.success}/${result.total}`);
    setReplayOpen(false);
    onMutated();
  };
  const batchLoading = batchRetryMutation.isPending || batchSkipMutation.isPending;
  const [chainTraceId, setChainTraceId] = useState<string | undefined>();
  const [chainVisible, setChainVisible] = useState(false);
  const chainQuery = useWorkflowJobChain(chainTraceId, chainVisible);
  const chain = chainQuery.data ?? null;
  const chainLoading = chainQuery.isFetching;

  const filterByStatus = useCallback(
    (st: WorkflowJobStatus) => {
      applySearch({ ...draftParams, status: st });
    },
    [applySearch, draftParams],
  );

  const handleBatch = useCallback(
    async (action: 'retry' | 'skip') => {
      if (selectedRowKeys.length === 0) return;
      const input = { body: { ids: selectedRowKeys } };
      const result = await (action === 'retry'
        ? batchRetryMutation.mutateAsync(input)
        : batchSkipMutation.mutateAsync(input));
      Toast.success(`已${action === 'retry' ? '重试' : '跳过'} ${result.success} 项`);
      clearSelection();
      onMutated();
    },
    [batchRetryMutation, batchSkipMutation, clearSelection, selectedRowKeys, onMutated],
  );

  const openDetail = useCallback((id: number) => {
    setDetailVisible(true);
    setDetailId(id);
  }, []);

  const openChain = useCallback((correlationId: string) => {
    setChainVisible(true);
    setChainTraceId(correlationId);
  }, []);

  // 4A correlationId 诊断包：聚合该链路涉及实例的诊断/轨迹/Token，导出 JSON 供工单留档/离线分析
  const [bundleLoading, setBundleLoading] = useState(false);
  const downloadTraceBundle = useCallback(async (correlationId: string) => {
    setBundleLoading(true);
    try {
      const bundle = await api(workflowEngineContract.jobChainBundle, { params: { correlationId } }, { silent: true });
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `workflow-trace-${correlationId}.json`);
    } catch {
      Toast.error('导出失败');
    } finally {
      setBundleLoading(false);
    }
  }, []);

  const handleRetry = useCallback(
    async (id: number) => {
      await retryMutation.mutateAsync({ params: { id }, body: {} });
      Toast.success('已重新入队');
      onMutated();
    },
    [retryMutation, onMutated],
  );

  const handleSkip = useCallback(
    async (id: number) => {
      await skipMutation.mutateAsync({ params: { id } });
      Toast.success('已跳过');
      onMutated();
    },
    [skipMutation, onMutated],
  );

  const columns: ColumnProps<WorkflowJob>[] = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    { title: '状态', dataIndex: 'status', width: 90, render: (v: WorkflowJobStatus) => renderStatusTag(v) },
    {
      title: '摘要',
      dataIndex: 'summary',
      minWidth: 180,
      render: (_: unknown, record: WorkflowJob) => {
        const text = jobSummaryText(record);
        return text === EMPTY_PLACEHOLDER ? (
          <Typography.Text size="small" type="tertiary">
            —
          </Typography.Text>
        ) : (
          <Tooltip content={text}>
            <Tag size="small" color="light-blue" type="light" style={{ maxWidth: '100%' }}>
              {text}
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: '流程',
      dataIndex: 'definitionName',
      width: 150,
      render: (v: string | null) => renderEllipsis(v ?? '未知流程'),
    },
    {
      title: '实例',
      dataIndex: 'instanceId',
      width: 240,
      render: (_: unknown, record: WorkflowJob) => {
        const noInstance = record.instanceId == null && !record.instanceTitle;
        const text = noInstance
          ? `系统事件${record.nodeKey ? ` · ${record.nodeKey}` : ''}`
          : [record.instanceTitle ?? `#${record.instanceId}`, record.nodeKey].filter(Boolean).join(' · ');
        return (
          <Typography.Text
            size="small"
            ellipsis={{ showTooltip: true }}
            style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}
          >
            {text}
          </Typography.Text>
        );
      },
    },
    {
      title: '尝试',
      dataIndex: 'attempts',
      width: 80,
      render: (_: unknown, record: WorkflowJob) => (
        <Typography.Text
          size="small"
          type={record.attempts >= record.maxAttempts && record.status !== 'succeeded' ? 'danger' : 'secondary'}
        >
          {record.attempts}/{record.maxAttempts}
        </Typography.Text>
      ),
    },
    dateTimeColumn('计划执行', 'runAt', { className: 'table-cell-muted' }),
    {
      title: '最近错误',
      dataIndex: 'lastError',
      width: 260,
      render: (v: string | null) =>
        v ? (
          <Tooltip content={<div style={{ maxWidth: 360, wordBreak: 'break-all' }}>{v}</div>}>
            <Typography.Text size="small" type="danger" ellipsis={{ rows: 1 }} style={{ maxWidth: 240 }}>
              {v}
            </Typography.Text>
          </Tooltip>
        ) : (
          <Typography.Text size="small" type="tertiary">
            —
          </Typography.Text>
        ),
    },
    { ...dateTimeColumn('创建时间', 'createdAt', { className: 'table-cell-muted' }), ...sortColumn('createdAt') },
    createOperationColumn<WorkflowJob>({
      width: 180,
      desktopInlineKeys: ['detail', 'retry'],
      actions: (record) => {
        const retryable = record.capabilities.retry;
        const skippable = ['pending', 'running', 'paused', 'failed', 'dead'].includes(record.status);
        return [
          { key: 'detail', label: '详情', onClick: () => void openDetail(record.id) },
          {
            key: 'retry',
            label: '重试',
            hidden: !canOperate || !retryable,
            loading: actingId === record.id,
            onClick: () => {
              Modal.confirm({
                title: '确定重新入队该作业？',
                content: '将重置尝试次数并立即排队执行',
                onOk: () => void handleRetry(record.id),
              });
            },
          },
          {
            key: 'skip',
            label: '跳过',
            danger: true,
            hidden: !canOperate || !skippable || !record.capabilities.cancel,
            loading: actingId === record.id,
            onClick: () => {
              confirmDanger({
                title: '确定跳过该作业？',
                content: '作业将被标记为已取消，不再执行',
                onOk: () => void handleSkip(record.id),
              });
            },
          },
        ];
      },
    }),
  ];

  const execColumns: ColumnProps<WorkflowJobExecution>[] = [
    { title: '轮次', dataIndex: 'generation', width: 64 },
    { title: '#', dataIndex: 'attempt', width: 56 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: WorkflowJobExecution['status']) => {
        const m = EXEC_STATUS_META[v];
        return (
          <Tag color={m?.color ?? 'grey'} size="small">
            {m?.text ?? v}
          </Tag>
        );
      },
    },
    {
      title: '请求',
      dataIndex: 'requestUrl',
      minWidth: 180,
      render: (_: unknown, r: WorkflowJobExecution) =>
        r.requestUrl ? (
          <Typography.Text size="small" ellipsis={{ showTooltip: true }} style={{ maxWidth: 240 }}>
            {r.requestMethod ? `${r.requestMethod} ` : ''}
            {r.requestUrl}
          </Typography.Text>
        ) : (
          <Typography.Text size="small" type="tertiary">
            —
          </Typography.Text>
        ),
    },
    { title: '响应码', dataIndex: 'responseStatus', width: 80, render: (v: number | null) => v ?? EMPTY_PLACEHOLDER },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 90,
      align: 'right',
      render: (v: number | null) => (v != null ? `${v}ms` : EMPTY_PLACEHOLDER),
    },
    {
      title: '错误',
      dataIndex: 'errorMessage',
      width: 200,
      render: (v: string | null) =>
        v ? (
          <Tooltip content={<div style={{ maxWidth: 360, wordBreak: 'break-all' }}>{v}</div>}>
            <Typography.Text size="small" type="danger" ellipsis={{ rows: 1 }} style={{ maxWidth: 200 }}>
              {v}
            </Typography.Text>
          </Tooltip>
        ) : (
          <Typography.Text size="small" type="tertiary">
            —
          </Typography.Text>
        ),
    },
    dateTimeColumn('完成时间', 'finishedAt', { className: 'table-cell-muted' }),
  ];

  const chainColumns: ColumnProps<WorkflowJob & { executions: WorkflowJobExecution[] }>[] = [
    dateTimeColumn('时间', 'createdAt', { className: 'table-cell-compact' }),
    {
      title: '类型',
      dataIndex: 'jobType',
      width: 130,
      render: (v: WorkflowJobType) => (
        <Tag color={JOB_TYPE_META[v].color} size="small">
          {JOB_TYPE_META[v].text}
        </Tag>
      ),
    },
    { title: '状态', dataIndex: 'status', width: 90, render: (v: WorkflowJobStatus) => renderStatusTag(v) },
    {
      title: '节点 / 实例',
      render: (_: unknown, r: WorkflowJob) => (
        <Typography.Text size="small">
          {r.nodeKey ?? EMPTY_PLACEHOLDER}
          {r.instanceId ? ` · #${r.instanceId}` : ''}
        </Typography.Text>
      ),
    },
    { title: '尝试', width: 64, render: (_: unknown, r: WorkflowJob) => `${r.attempts}/${r.maxAttempts}` },
  ];

  const clusterTreeData: ClusterTreeRow[] = useMemo(
    () =>
      clusters.map((c) => ({
        id: `c:${c.key}`,
        kind: 'cluster' as const,
        cluster: c,
        job: null,
        failedAt: c.lastAt,
        lastError: c.jobs[0]?.lastError ?? null,
        children: c.jobs.map((j) => ({
          id: `j:${j.id}`,
          kind: 'job' as const,
          cluster: null,
          job: j,
          failedAt: j.failedAt,
          lastError: j.lastError,
        })),
      })),
    [clusters],
  );

  const clusterTree = useTreeExpansion(clusterTreeData, { collectKeys: collectClusterRowKeys });

  /** 聚类树列：父行看规模与时间窗，子行看作业来源、执行进程与完整错误 */
  const clusterColumns: ColumnProps<ClusterTreeRow>[] = [
    {
      title: '聚类 / 作业',
      dataIndex: 'id',
      render: (_: unknown, row: ClusterTreeRow) => {
        if (row.kind === 'cluster' && row.cluster) {
          return (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                minWidth: 0,
                maxWidth: 'calc(100% - 28px)',
                verticalAlign: 'middle',
              }}
            >
              <Typography.Text size="small" strong ellipsis={{ showTooltip: true }} style={{ minWidth: 0 }}>
                {row.cluster.label}
              </Typography.Text>
              <Tag size="small" color="red" type="light" style={{ flexShrink: 0 }}>
                {row.cluster.count} 条
              </Tag>
            </span>
          );
        }
        const j = row.job!;
        const noInstance = j.instanceId == null && !j.instanceTitle;
        const instanceText = noInstance
          ? `系统事件${j.nodeKey ? ` · ${j.nodeKey}` : ''}`
          : [j.instanceTitle ?? `#${j.instanceId}`, j.definitionName ?? '未知流程', j.nodeKey]
              .filter(Boolean)
              .join(' · ');
        return (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              minWidth: 0,
              maxWidth: '100%',
              verticalAlign: 'middle',
            }}
          >
            <Typography.Text size="small" type="tertiary" style={{ flexShrink: 0 }}>
              #{j.id}
            </Typography.Text>
            <Typography.Text
              size="small"
              ellipsis={{ showTooltip: true }}
              style={{ minWidth: 0, flex: 1, whiteSpace: 'nowrap' }}
            >
              {instanceText}
            </Typography.Text>
          </span>
        );
      },
    },
    // 集群行聚合组内作业类型，作业行展示类型 + 状态；两行都走同一套溢出标签列
    overflowTagColumn<ClusterTreeRow>({
      title: '类型 / 状态',
      dataIndex: 'kind',
      width: 220,
      contentWidth: 188,
      getItems: (_v, row) => {
        if (row.kind === 'cluster' && row.cluster) {
          return row.cluster.jobTypes.map((t) => {
            const meta = JOB_TYPE_META[t as WorkflowJobType];
            return { key: t, label: meta?.text ?? t, color: meta?.color ?? 'grey' };
          });
        }
        const j = row.job!;
        const meta = JOB_TYPE_META[j.jobType as WorkflowJobType];
        const statusMeta = JOB_STATUS_META[j.status as WorkflowJobStatus];
        return [
          { key: 'type', label: meta?.text ?? j.jobType, color: meta?.color ?? 'grey' },
          { key: 'status', label: statusMeta?.text ?? j.status, color: statusMeta?.color ?? 'grey' },
        ];
      },
      tagSize: 'small',
      popoverWidth: 220,
    }),
    {
      title: '执行进程 / 尝试',
      dataIndex: 'job',
      width: 140,
      render: (_: unknown, row: ClusterTreeRow) => {
        if (row.kind === 'cluster') {
          return (
            <Typography.Text size="small" type="tertiary">
              涉及 {row.cluster?.instanceCount ?? 0} 个实例
            </Typography.Text>
          );
        }
        const j = row.job!;
        return (
          <div style={{ minWidth: 0 }}>
            {renderEllipsis(j.lockedBy)}
            <Typography.Text size="small" type="tertiary" style={{ display: 'block' }}>
              尝试 {j.attempts}/{j.maxAttempts}
            </Typography.Text>
          </div>
        );
      },
    },
    dateTimeColumn('最近失败', 'failedAt', { className: 'table-cell-muted' }),
    {
      title: '完整错误',
      dataIndex: 'lastError',
      width: 210,
      render: (v: string | null) =>
        v ? (
          <Tooltip content={<div style={{ maxWidth: 420, wordBreak: 'break-all' }}>{v}</div>}>
            <Typography.Text size="small" type="danger" ellipsis={{ rows: 1 }} style={{ maxWidth: 190 }}>
              {v}
            </Typography.Text>
          </Tooltip>
        ) : (
          <Typography.Text size="small" type="tertiary">
            {EMPTY_PLACEHOLDER}
          </Typography.Text>
        ),
    },
    createOperationColumn<ClusterTreeRow>({
      width: 180,
      desktopInlineKeys: ['replay', 'detail'],
      actions: (row) => [
        {
          key: 'replay',
          label: '重放该簇',
          onClick: () => {
            if (row.cluster) replayCluster(row.cluster);
          },
          hidden:
            row.kind !== 'cluster' ||
            !canOperate ||
            (row.cluster?.dimension === 'reason' && !row.cluster?.reasonKeyword),
        },
        {
          key: 'detail',
          label: '详情',
          onClick: () => {
            if (row.job) {
              setClustersOpen(false);
              openDetail(row.job.id);
            }
          },
          hidden: row.kind !== 'job',
        },
      ],
    }),
  ];

  return (
    <>
      {summaryLoading ? (
        <div style={{ marginBottom: 12 }}>
          <Skeleton active loading placeholder={<Skeleton.Title style={{ width: 360, height: 28, marginBottom: 0 }} />}>
            {null}
          </Skeleton>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <Tag size="large" color={jobType ? JOB_TYPE_META[jobType].color : 'grey'}>
            {jobType ? JOB_TYPE_META[jobType].text : '全部类型'}
          </Tag>
          <Tag size="large" color="grey">
            总数 {summary.total}
          </Tag>
          <Tag size="large" color="grey">
            待处理 {summary.pending}
          </Tag>
          <Tag size="large" color="blue">
            运行中 {summary.running}
          </Tag>
          <Tag size="large" color="grey">
            已暂停 {summary.paused}
          </Tag>
          <Tag
            size="large"
            color="orange"
            style={{ cursor: summary.failed > 0 ? 'pointer' : 'default' }}
            onClick={() => {
              if (summary.failed > 0) filterByStatus('failed');
            }}
          >
            失败 {summary.failed}
          </Tag>
          <Tag
            size="large"
            color="red"
            style={{ cursor: summary.dead > 0 ? 'pointer' : 'default' }}
            onClick={() => {
              if (summary.dead > 0) filterByStatus('dead');
            }}
          >
            死信 {summary.dead}
          </Tag>
          <Tag size="large" color="green">
            成功 {summary.succeeded}
          </Tag>
          <Tag size="large" color="grey">
            已取消 {summary.canceled}
          </Tag>
        </div>
      )}

      <ListSearchToolbar
        keyword={<KeywordInput placeholder="幂等键 / TraceId / 节点" {...bindKeyword('keyword')} />}
        filters={<StatusSelect items={JOB_STATUS_OPTIONS} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        actions={
          <>
            <Button type="tertiary" onClick={() => void openClusters()}>
              失败聚类
            </Button>
            {canOperate && (
              <Button type="warning" onClick={() => openReplay()}>
                重放死信
              </Button>
            )}
          </>
        }
        filterTitle={`${jobType ? JOB_TYPE_META[jobType].text : '全部类型'}筛选`}
      />

      {canOperate && selectedRowKeys.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            marginBottom: 12,
            padding: '8px 12px',
            background: 'var(--semi-color-primary-light-default)',
            borderRadius: 'var(--semi-border-radius-medium)',
          }}
        >
          <Typography.Text size="small">
            已选 <b>{selectedRowKeys.length}</b> 项
          </Typography.Text>
          <Popconfirm
            title={`确定批量重试选中的 ${selectedRowKeys.length} 项？`}
            content="不满足条件（成功/运行中）的将自动跳过"
            onConfirm={() => void handleBatch('retry')}
          >
            <Button size="small" type="primary" loading={batchLoading}>
              批量重试
            </Button>
          </Popconfirm>
          <Popconfirm
            title={`确定批量跳过选中的 ${selectedRowKeys.length} 项？`}
            content="作业将被标记为已取消，不再执行"
            onConfirm={() => void handleBatch('skip')}
          >
            <Button size="small" type="danger" loading={batchLoading}>
              批量跳过
            </Button>
          </Popconfirm>
          <Button size="small" theme="borderless" onClick={clearSelection}>
            取消选择
          </Button>
        </div>
      )}

      <ConfigurableTable<WorkflowJob>
        columns={columns}
        onChange={(change) => changeSort(change, () => setPage(1))}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          rowSelection: canOperate ? rowSelection : undefined,
        })}
      />

      <SideSheet
        title={detail ? `作业 #${detail.id} 详情` : '作业详情'}
        visible={detailVisible}
        onCancel={() => setDetailVisible(false)}
        width="min(720px, 96vw)"
      >
        {detailLoading && <Empty description="加载中…" />}
        {!detailLoading && detail && (
          <Space vertical align="start" style={{ width: '100%' }} spacing={16}>
            <Descriptions
              align="left"
              size="small"
              data={[
                {
                  key: '作业类型',
                  value: (
                    <Tag color={JOB_TYPE_META[detail.jobType].color} size="small">
                      {JOB_TYPE_META[detail.jobType].text}
                    </Tag>
                  ),
                },
                { key: '状态', value: renderStatusTag(detail.status) },
                { key: '流程', value: detail.definitionName ?? EMPTY_PLACEHOLDER },
                {
                  key: '实例',
                  value: detail.instanceId
                    ? `#${detail.instanceId}${detail.instanceTitle ? ` · ${detail.instanceTitle}` : ''}`
                    : '系统事件',
                },
                {
                  key: '任务 / 节点',
                  value: `${detail.taskId ? `#${detail.taskId}` : EMPTY_PLACEHOLDER}${detail.nodeKey ? ` / ${detail.nodeKey}` : ''}`,
                },
                { key: '尝试次数', value: `${detail.attempts}/${detail.maxAttempts}` },
                { key: '执行轮次', value: detail.generation },
                { key: '单次时限', value: formatDurationMs(detail.executionTimeoutMs) },
                { key: '优先级', value: detail.priority },
                { key: '计划执行', value: formatDateTime(detail.runAt) },
                { key: '幂等键', value: detail.idempotencyKey ?? EMPTY_PLACEHOLDER },
                {
                  key: 'TraceId',
                  value: detail.correlationId ? (
                    <Space spacing={4} wrap>
                      <Typography.Text copyable style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        {detail.correlationId}
                      </Typography.Text>
                      <Button
                        theme="borderless"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => detail.correlationId && void openChain(detail.correlationId)}
                      >
                        查看链路
                      </Button>
                    </Space>
                  ) : (
                    EMPTY_PLACEHOLDER
                  ),
                },
                {
                  key: '锁定',
                  value: detail.lockedBy
                    ? `${detail.lockedBy}（${detail.lockedAt ? formatDateTime(detail.lockedAt) : EMPTY_PLACEHOLDER}）`
                    : EMPTY_PLACEHOLDER,
                },
                { key: '租约到期', value: detail.leaseUntil ? formatDateTime(detail.leaseUntil) : EMPTY_PLACEHOLDER },
                {
                  key: '执行截止',
                  value: detail.executionDeadline ? formatDateTime(detail.executionDeadline) : EMPTY_PLACEHOLDER,
                },
                { key: '创建时间', value: formatDateTime(detail.createdAt) },
                { key: '更新时间', value: formatDateTime(detail.updatedAt) },
              ]}
            />

            {detail.lastError && (
              <div style={{ width: '100%' }}>
                <Typography.Text strong type="danger">
                  最近错误
                </Typography.Text>
                <div
                  style={{
                    marginTop: 4,
                    padding: 8,
                    background: 'var(--semi-color-danger-light-default)',
                    borderRadius: 'var(--semi-border-radius-medium)',
                    wordBreak: 'break-all',
                    fontSize: 12,
                  }}
                >
                  {detail.lastError}
                </div>
              </div>
            )}

            <div style={{ width: '100%' }}>
              <Typography.Text strong>Payload</Typography.Text>
              <div style={{ marginTop: 4 }}>
                <JsonViewer
                  value={JSON.stringify(detail.payload ?? {}, null, 2)}
                  height={Math.min(
                    240,
                    Math.max(80, JSON.stringify(detail.payload ?? {}, null, 2).split('\n').length * 18),
                  )}
                  width="100%"
                  options={{ readOnly: true, autoWrap: true }}
                />
              </div>
            </div>

            <div style={{ width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <Typography.Text strong>执行记录（{detail.executions.length}）</Typography.Text>
                {detail.executions.length > 0 && (
                  <RadioGroup
                    type="button"
                    value={execView}
                    onChange={(e) => setExecView(e.target.value as 'timeline' | 'table')}
                  >
                    <Radio value="timeline">时间线</Radio>
                    <Radio value="table">表格</Radio>
                  </RadioGroup>
                )}
              </div>
              {detail.executions.length > 0 ? (
                execView === 'timeline' ? (
                  renderExecutionTimeline(detail.executions)
                ) : (
                  <ConfigurableTable
                    columnSettingsKey="workflow-job-executions"
                    columns={execColumns}
                    {...listTableProps({ ...detailQuery, data: detail.executions })}
                  />
                )
              ) : (
                <Empty description="暂无执行记录" />
              )}
            </div>

            {canOperate && (
              <Space>
                {detail.capabilities.confirmResult && (
                  <Button
                    type="warning"
                    onClick={() => {
                      let evidence = '';
                      let outcome: 'success' | 'failure' = 'success';
                      Modal.confirm({
                        title: '核对外部执行结果',
                        content: (
                          <div>
                            <Typography.Paragraph>
                              核对外部平台单据后填写证据。确认成功只收敛本地状态；确认失败后允许安全重试。
                            </Typography.Paragraph>
                            <RadioGroup
                              defaultValue="success"
                              onChange={(e) => {
                                outcome = e.target.value;
                              }}
                            >
                              <Radio value="success">外部已成功</Radio>
                              <Radio value="failure">外部确认失败</Radio>
                            </RadioGroup>
                            <Input
                              placeholder="必填：外部单号、查询结果与核对依据"
                              onChange={(v) => {
                                evidence = v;
                              }}
                            />
                          </div>
                        ),
                        onOk: async () => {
                          if (evidence.trim().length < 5) {
                            Toast.warning('请填写至少5个字符的核对证据');
                            throw new Error('missing evidence');
                          }
                          await api(workflowEngineContract.confirmResult, {
                            params: { id: detail.id },
                            body: { generation: detail.generation, outcome, evidence },
                          });
                          await detailQuery.refetch();
                          onMutated();
                        },
                      });
                    }}
                  >
                    确认外部结果
                  </Button>
                )}
                {detail.capabilities.retry && (
                  <Popconfirm title="确定重新入队该作业？" onConfirm={() => void handleRetry(detail.id)}>
                    <Button type="primary" loading={actingId === detail.id}>
                      重试
                    </Button>
                  </Popconfirm>
                )}
                {detail.capabilities.cancel && (
                  <Popconfirm title="确定跳过该作业？" onConfirm={() => void handleSkip(detail.id)}>
                    <Button type="danger" loading={actingId === detail.id}>
                      跳过
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            )}
          </Space>
        )}
      </SideSheet>

      <SideSheet
        title={chain ? `作业链路（${chain.stats.total}）` : '作业链路'}
        visible={chainVisible}
        onCancel={() => {
          setChainVisible(false);
          setChainTraceId(undefined);
        }}
        width="min(720px, 96vw)"
      >
        {chainLoading && <Empty description="加载中…" />}
        {!chainLoading && chain && (
          <Space vertical align="start" style={{ width: '100%' }} spacing={12}>
            <div
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}
            >
              <Typography.Text size="small" type="tertiary" style={{ wordBreak: 'break-all' }}>
                correlationId：{chain.correlationId}
              </Typography.Text>
              <Button
                size="small"
                theme="borderless"
                icon={<Download size={14} />}
                loading={bundleLoading}
                onClick={() => void downloadTraceBundle(chain.correlationId)}
              >
                导出诊断包
              </Button>
            </div>
            <Space wrap spacing={6}>
              <Tag color="grey">共 {chain.stats.total}</Tag>
              {chain.stats.pending > 0 && <Tag color="amber">待处理 {chain.stats.pending}</Tag>}
              {chain.stats.running > 0 && <Tag color="blue">运行中 {chain.stats.running}</Tag>}
              {chain.stats.paused > 0 && <Tag color="grey">已暂停 {chain.stats.paused}</Tag>}
              {chain.stats.succeeded > 0 && <Tag color="green">成功 {chain.stats.succeeded}</Tag>}
              {chain.stats.failed > 0 && <Tag color="orange">失败 {chain.stats.failed}</Tag>}
              {chain.stats.dead > 0 && <Tag color="red">死信 {chain.stats.dead}</Tag>}
              {chain.stats.canceled > 0 && <Tag color="grey">已取消 {chain.stats.canceled}</Tag>}
              <Tag color="violet">涉及实例 {chain.stats.instanceIds.length}</Tag>
            </Space>
            <ConfigurableTable
              columnSettingsKey="workflow-job-chain"
              style={{ width: '100%' }}
              columns={chainColumns}
              {...listTableProps({ ...chainQuery, data: chain.jobs })}
              onRow={(record) => ({
                onClick: () => {
                  if (record) void openDetail(record.id);
                },
                style: { cursor: 'pointer' },
              })}
            />
          </Space>
        )}
      </SideSheet>
      <Modal
        title="失败原因聚类"
        visible={clustersOpen}
        onCancel={() => setClustersOpen(false)}
        footer={null}
        width={1200}
        closeOnEsc
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 12,
          }}
        >
          <Space>
            <RadioGroup
              type="button"
              value={clusterDim}
              onChange={(e) => void openClusters(e.target.value as ClusterDimension)}
            >
              {CLUSTER_DIM_OPTIONS.map((o) => (
                <Radio key={o.value} value={o.value}>
                  {o.label}
                </Radio>
              ))}
            </RadioGroup>
            {clusterTree.allRowKeys.length > 0 && (
              <Button
                type="tertiary"
                icon={clusterTree.isAllExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
                onClick={clusterTree.toggleExpandAll}
              >
                {clusterTree.isAllExpanded ? '全部折叠' : '全部展开'}
              </Button>
            )}
          </Space>
          <Typography.Text type="tertiary" size="small">
            统计全部死信 / 失败作业（跨队列），每簇展示最近 10 条成员作业
          </Typography.Text>
        </div>
        <ConfigurableTable
          columnSettingsKey="workflow-job-failure-clusters"
          columns={clusterColumns}
          {...listTableProps(
            { ...clustersQuery, data: clusterTreeData },
            { empty: <Empty description="暂无失败/死信作业" /> },
          )}
          expandRowByClick
          expandedRowKeys={clusterTree.expandedRowKeys}
          onExpandedRowsChange={clusterTree.onExpandedRowsChange}
        />
      </Modal>

      <Modal
        title="条件重放（死信 / 失败作业）"
        visible={replayOpen}
        closeOnEsc
        onCancel={() => setReplayOpen(false)}
        okText="确认重放"
        cancelText="取消"
        onOk={() => void doReplay()}
        okButtonProps={{
          loading: replayMutation.isPending,
          type: 'warning',
          disabled: replayPreview == null || !previewToken || replayReason.trim().length < 2,
        }}
        width={640}
      >
        <Input
          placeholder="必填：重放原因"
          value={replayReason}
          onChange={setReplayReason}
          style={{ marginBottom: 12 }}
        />
        <Form
          key={replayFormKey}
          labelPosition="left"
          labelWidth={100}
          initValues={replayFilter}
          onValueChange={(values, changed) => {
            setReplayFilter((s) => ({
              ...s,
              ...values,
              ratePerSecond: typeof values.ratePerSecond === 'number' ? values.ratePerSecond : s.ratePerSecond,
              limit: typeof values.limit === 'number' ? values.limit : s.limit,
            }));
            const key = Object.keys(changed ?? {})[0];
            if (key && key !== 'ratePerSecond' && key !== 'limit') setReplayPreview(null);
          }}
        >
          <Row gutter={16}>
            <Col span={12}>
              <Form.Select
                field="status"
                label="目标状态"
                style={{ width: '100%' }}
                optionList={REPLAY_STATUS_OPTIONS}
              />
            </Col>
            <Col span={12}>
              <Form.Select
                field="jobType"
                label="作业类型"
                placeholder="全部类型"
                showClear
                style={{ width: '100%' }}
                optionList={JOB_TYPE_OPTIONS}
              />
            </Col>
            <Col span={12}>
              <Form.InputNumber
                field="instanceId"
                label="实例 ID"
                placeholder="不限"
                min={1}
                style={{ width: '100%' }}
              />
            </Col>
            <Col span={12}>
              <Form.Input field="correlationId" label="TraceId" placeholder="不限" showClear />
            </Col>
            <Col span={12}>
              <Form.Input field="reasonKeyword" label="错误关键字" placeholder="按 lastError 模糊匹配" showClear />
            </Col>
            <Col span={12}>
              <Form.InputNumber
                field="olderThanMinutes"
                label="入库超过"
                placeholder="不限"
                min={0}
                suffix="分钟"
                style={{ width: '100%' }}
              />
            </Col>
            <Col span={12}>
              <Form.InputNumber
                field="ratePerSecond"
                label="限流速率"
                min={1}
                max={200}
                suffix="条/秒"
                style={{ width: '100%' }}
              />
            </Col>
            <Col span={12}>
              <Form.InputNumber
                field="limit"
                label="单次上限"
                min={1}
                max={500}
                suffix="条"
                style={{ width: '100%' }}
              />
            </Col>
          </Row>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
            <Button
              size="small"
              theme="light"
              loading={replayPreviewMutation.isPending}
              onClick={() => void doPreview()}
            >
              预览匹配数
            </Button>
            {replayPreview !== null && (
              <Typography.Text type="tertiary" size="small">
                匹配 <b>{replayPreview}</b> 条，本次将重放 <b>{Math.min(replayPreview, replayFilter.limit)}</b>{' '}
                条，预计约{' '}
                {Math.max(
                  1,
                  Math.ceil(Math.min(replayPreview, replayFilter.limit) / Math.max(1, replayFilter.ratePerSecond)),
                )}{' '}
                秒错峰完成
                {replayPreview > replayFilter.limit && '（超上限部分需再次重放）'}
              </Typography.Text>
            )}
          </div>
        </Form>
      </Modal>
    </>
  );
}

// ───────────────────────── 作业账本（按类型分 Tab） ─────────────────────────

function RuntimeStatusBar({ onDeadClick }: Readonly<{ onDeadClick?: () => void }>) {
  const statusQuery = useWorkflowJobRuntimeStatus();
  const status = statusQuery.data ?? null;
  const danger = 'var(--semi-color-danger)';

  const workerTip = status?.workers.length
    ? status.workers
        .map(
          (w) =>
            `${w.hostname ?? w.nodeId}｜在途 ${w.runningJobCount}｜心跳 ${w.lastHeartbeatAt ?? EMPTY_PLACEHOLDER}${w.fresh ? '' : '（离线）'}`,
        )
        .join('\n')
    : '暂无注册节点';

  // 'YYYY-MM-DD HH:mm:ss' → 数值位展示时间、副文案展示日期，避免长串在数值字号下折行
  const [claimDate, claimTime] = (status?.lastClaimedAt ?? '').split(' ');

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Typography.Text strong>运行状态</Typography.Text>
        <RefreshButton onClick={() => void statusQuery.refetch()} loading={statusQuery.isFetching} />
      </div>
      {statusQuery.isLoading ? (
        <StatGridSkeleton count={11} minItemWidth={150} />
      ) : (
        <StatGrid minItemWidth={150}>
          <Tooltip content={<pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{workerTip}</pre>}>
            <div style={{ minWidth: 0 }}>
              <StatCard
                title="存活 Worker"
                value={`${status?.activeWorkers ?? EMPTY_PLACEHOLDER} / ${status?.totalWorkers ?? EMPTY_PLACEHOLDER}`}
              />
            </div>
          </Tooltip>
          <StatCard title="在途作业" value={status?.runningJobs ?? EMPTY_PLACEHOLDER} />
          <StatCard
            title="执行槽"
            value={status ? `${status.activeSlots} / ${status.totalSlots}` : EMPTY_PLACEHOLDER}
          />
          <StatCard
            title="卡死"
            value={status?.stuckRunningJobs ?? EMPTY_PLACEHOLDER}
            accent={status && status.stuckRunningJobs > 0 ? danger : undefined}
          />
          <StatCard
            title="积压"
            value={status?.backlog ?? EMPTY_PLACEHOLDER}
            accent={status && status.backlog > 0 ? danger : undefined}
          />
          <StatCard
            title="最老排队"
            value={status?.oldestDueSeconds != null ? `${Math.floor(status.oldestDueSeconds)}s` : EMPTY_PLACEHOLDER}
            accent={status && (status.oldestDueSeconds ?? 0) >= 120 ? danger : undefined}
          />
          <StatCard
            title="排队 p95(1h)"
            value={status?.queueP95Ms != null ? `${status.queueP95Ms}ms` : EMPTY_PLACEHOLDER}
          />
          {status && status.deadLetter > 0 && onDeadClick ? (
            <Tooltip content="查看失败原因聚类（跨队列），可按簇重放">
              <div style={{ minWidth: 0 }}>
                <StatCard title="死信" value={status.deadLetter} accent={danger} onClick={onDeadClick} />
              </div>
            </Tooltip>
          ) : (
            <StatCard
              title="死信"
              value={status?.deadLetter ?? EMPTY_PLACEHOLDER}
              accent={status && status.deadLetter > 0 ? danger : undefined}
            />
          )}
          <StatCard title="最后领取" value={claimTime ?? EMPTY_PLACEHOLDER} sub={claimDate || undefined} />
          <StatCard
            title="失败率(1h)"
            value={status ? `${status.failureRate}%` : EMPTY_PLACEHOLDER}
            accent={status && status.failureRate >= 20 ? danger : undefined}
          />
          <StatCard
            title="平均耗时(1h)"
            value={status?.avgDurationMs != null ? `${status.avgDurationMs}ms` : EMPTY_PLACEHOLDER}
          />
        </StatGrid>
      )}
    </div>
  );
}

export default function WorkflowJobsView({ initialStatus }: Readonly<{ initialStatus?: WorkflowJobStatus }> = {}) {
  const { hasPermission } = usePermission();
  const [activeType, setActiveType] = useState<WorkflowJobType | 'all'>('all');
  const [clustersSignal, setClustersSignal] = useState(0);
  const summaryQuery = useWorkflowJobSummary();
  const summaryMap = useMemo(() => {
    const next: Record<string, WorkflowJobSummaryItem> = {};
    for (const item of summaryQuery.data ?? []) next[item.jobType] = item;
    return next;
  }, [summaryQuery.data]);

  return (
    <>
      {hasPermission('workflow:engine:platform') && (
        <RuntimeStatusBar onDeadClick={() => setClustersSignal((s) => s + 1)} />
      )}
      <Tabs type="line" collapsible="auto" activeKey={activeType} onChange={(k) => setActiveType(k as WorkflowJobType)}>
        <TabPane itemKey="all" tab="全部类型">
          {activeType === 'all' && (
            <JobTypePanel
              summary={(summaryQuery.data ?? []).reduce(
                (acc, row) => ({
                  ...acc,
                  total: acc.total + row.total,
                  pending: acc.pending + row.pending,
                  running: acc.running + row.running,
                  paused: acc.paused + row.paused,
                  succeeded: acc.succeeded + row.succeeded,
                  failed: acc.failed + row.failed,
                  dead: acc.dead + row.dead,
                  canceled: acc.canceled + row.canceled,
                }),
                EMPTY_SUMMARY(JOB_TYPES[0]),
              )}
              summaryLoading={summaryQuery.isLoading}
              onMutated={() => void summaryQuery.refetch()}
              clustersSignal={clustersSignal}
              initialStatus={initialStatus}
            />
          )}
        </TabPane>
        {JOB_TYPES.map((t) => {
          const item = summaryMap[t] ?? EMPTY_SUMMARY(t);
          const problem = item.failed + item.dead;
          return (
            <TabPane
              key={t}
              itemKey={t}
              tab={
                <Space spacing={6}>
                  {JOB_TYPE_META[t].text}
                  {summaryQuery.isLoading ? (
                    <Skeleton
                      active
                      loading
                      placeholder={<Skeleton.Title style={{ width: 18, height: 14, marginBottom: 0 }} />}
                    >
                      {null}
                    </Skeleton>
                  ) : (
                    <Tag
                      size="small"
                      color={problem > 0 ? 'red' : 'grey'}
                      style={{
                        minWidth: 18,
                        textAlign: 'center',
                        padding: '0 6px',
                        borderRadius: 'var(--semi-border-radius-large)',
                      }}
                    >
                      {item.total}
                    </Tag>
                  )}
                </Space>
              }
            >
              {activeType === t && (
                <JobTypePanel
                  jobType={t}
                  summary={item}
                  summaryLoading={summaryQuery.isLoading}
                  onMutated={() => void summaryQuery.refetch()}
                  clustersSignal={clustersSignal}
                  initialStatus={initialStatus}
                />
              )}
            </TabPane>
          );
        })}
      </Tabs>
    </>
  );
}
