import { useCallback, useMemo, useState } from 'react';
import {
  Button,
  Col,
  Dropdown,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Popover,
  Row,
  Select,
  Skeleton,
  Space,
  Tabs,
  TabPane,
  Tag,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  GaugeCircle,
  Layers,
  LifeBuoy,
  RefreshCw,
  Stethoscope,
  Timer,
  TimerReset,
  TrendingUp,
  Wrench,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  WORKFLOW_ENGINE_ACTION_KEY_OPTIONS,
  WORKFLOW_ENGINE_QUEUE_KEY_LABELS,
  type WorkflowEngineActionKey,
  type WorkflowEngineActionPreview,
  type WorkflowEngineActionSampleJob,
  type WorkflowEngineDefinitionValidationItem,
  type WorkflowEngineIntrospection,
  type WorkflowEngineOutboxEvent,
  type WorkflowEngineQueueKey,
  type WorkflowEngineRuntimeTask,
  type WorkflowEngineTriggerExecution,
} from '@zenith/shared/workflow';
import { WORKFLOW_JOB_STATUS_META as JOB_STATUS_META } from './constants';
import { UserAvatar } from '@/components/UserAvatar';
import ConfigurableTable from '@/components/ConfigurableTable';
import WorkflowInstanceCell from '@/components/workflow/WorkflowInstanceCell';
import {
  AreaChart,
  LineChart,
  StatGrid,
  chartOptions,
  makeAreaSpec,
  makeLineSpec,
  useChartPalette,
} from '@/components/charts';
import { formatDateTime } from '@/utils/date';
import WorkflowBatchRecoveryModal from './WorkflowBatchRecoveryModal';
import {
  useWorkflowEngineAction,
  useWorkflowEngineActionPreview,
  useWorkflowEngineDiagnostics,
} from '@/hooks/queries/workflow-monitor';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { formatDurationMs } from '@/utils/format';
import { usePermission } from '@/hooks/usePermission';
import {
  AUTO_REFRESH_OPTIONS,
  exportDiagnostics,
  formatAge,
  HISTORY_RANGE_OPTIONS,
  hourLabel,
  hourTooltip,
  rawTag,
  renderJsonBlock,
  STATUS_RANK,
  THRESHOLD_OPTIONS,
  workflowJobTypeLabel,
  workflowNodeTypeLabel,
} from './diagnostics-helpers';
import {
  ApdexBar,
  ComponentHealthItem,
  DeltaChip,
  FreshnessLabel,
  GoldenTile,
  HealthRadial,
  HistogramBars,
  IssuesPanel,
  MicroStat,
  QueueSaturation,
  ScoreBreakdown,
  SectionTitle,
} from './WorkflowDiagnosticsWidgets';

interface Props {
  /** 深链：打开某个实例的运行时诊断抽屉（由 WorkflowMonitorPage 提供） */
  onOpenInstanceDiagnostics?: (instanceId: number) => void;
}

export default function WorkflowEngineDiagnosticsView({ onOpenInstanceDiagnostics }: Props) {
  const palette = useChartPalette();
  const { hasPermission } = usePermission();
  const canOperateEngine = hasPermission('workflow:engine:operate');
  const canRecoverInstances = hasPermission('workflow:instance:intervene');
  const [thresholdMinutes, setThresholdMinutes] = useState(30);
  const [autoRefresh, setAutoRefresh] = useState(0);
  const [historyHours, setHistoryHours] = useState(24);
  const diagnosticsQuery = useWorkflowEngineDiagnostics(
    { thresholdMinutes, historyHours },
    autoRefresh > 0 ? autoRefresh * 1000 : false,
  );
  const data = diagnosticsQuery.data?.introspection ?? null;
  const history = diagnosticsQuery.data?.history ?? null;
  const lastUpdated = diagnosticsQuery.data?.fetchedAt ?? null;
  const loading = diagnosticsQuery.isFetching;
  const [actionLoading, setActionLoading] = useState<WorkflowEngineActionKey | null>(null);
  const [actionReason, setActionReason] = useState('');
  const actionPreviewMutation = useWorkflowEngineActionPreview();
  const actionMutation = useWorkflowEngineAction();

  const [batchRecoveryVisible, setBatchRecoveryVisible] = useState(false);

  // 运维动作：筛选 + 预览 + 执行（参考作业账本「条件重放」）
  const [actionMenuVisible, setActionMenuVisible] = useState(false);
  const [actionModal, setActionModal] = useState<{ key: WorkflowEngineActionKey; label: string } | null>(null);
  const [actionFilter, setActionFilter] = useState<{ instanceId?: number; olderThanMinutes?: number; limit: number }>({
    limit: 200,
  });
  const [actionFormKey, setActionFormKey] = useState(0);
  const [actionPreview, setActionPreview] = useState<WorkflowEngineActionPreview | null>(null);
  const [actionPreviewLoading, setActionPreviewLoading] = useState(false);

  const openActionModal = useCallback((key: WorkflowEngineActionKey, label: string) => {
    setActionMenuVisible(false);
    setActionModal({ key, label });
    setActionFilter({ limit: 200 });
    setActionPreview(null);
    setActionFormKey((k) => k + 1);
  }, []);

  const previewAction = useCallback(
    async (key: WorkflowEngineActionKey, filter: { instanceId?: number; olderThanMinutes?: number; limit: number }) => {
      setActionPreviewLoading(true);
      try {
        const result = await actionPreviewMutation.mutateAsync({ params: { action: key }, body: filter });
        setActionPreview(result);
      } finally {
        setActionPreviewLoading(false);
      }
    },
    [actionPreviewMutation],
  );

  const confirmAction = useCallback(async () => {
    if (!actionModal || !actionPreview || actionReason.trim().length < 2) return;
    setActionLoading(actionModal.key);
    try {
      const result = await actionMutation.mutateAsync({
        params: { action: actionModal.key },
        body: { ...actionFilter, previewToken: actionPreview.previewToken, reason: actionReason },
      });
      if (result.ok) {
        Toast.success({ content: result.message, duration: 4 });
      } else {
        Toast.warning({ content: result.message || `${actionModal.label}补投未提交`, duration: 4 });
      }
      setActionModal(null);
      await diagnosticsQuery.refetch();
    } catch {
      Toast.error(`${actionModal.label}补投提交失败`);
    } finally {
      setActionLoading(null);
    }
  }, [actionModal, actionFilter, actionMutation, diagnosticsQuery, actionPreview, actionReason]);

  const exportReport = useCallback(() => {
    if (!data) return;
    const stamp = (data.generatedAt || formatDateTime(new Date())).replace(/[: ]/g, '-');
    exportDiagnostics(
      `engine-diagnostics-${stamp}.json`,
      JSON.stringify({ introspection: data, history }, null, 2),
      'application/json',
    );
    Toast.success('诊断快照已导出');
  }, [data, history]);

  const criticalCount = useMemo(() => data?.completeness.criticalTotal ?? 0, [data]);
  const warningCount = useMemo(() => data?.completeness.warningTotal ?? 0, [data]);

  const nodeTypeRows = useMemo(
    () =>
      Object.entries(data?.definitions.nodeTypeCounts ?? {}).map(([type, count]) => ({
        type,
        label: workflowNodeTypeLabel(type),
        count,
      })),
    [data],
  );

  const eventTrendSpec = useMemo(
    () =>
      makeAreaSpec({
        data: data?.telemetry.events.series24h ?? [],
        xField: 'hour',
        series: [
          { field: 'success', name: '成功', color: palette.success },
          { field: 'failed', name: '失败', color: palette.danger },
        ],
        palette,
        legend: true,
        axis: { xLabel: hourLabel },
        tooltip: { title: hourTooltip },
      }),
    [data?.telemetry.events.series24h, palette],
  );

  const instanceTrendSpec = useMemo(
    () =>
      makeLineSpec({
        data: data?.telemetry.instances.series24h ?? [],
        xField: 'hour',
        series: [
          { field: 'created', name: '发起', color: palette.primary },
          { field: 'completed', name: '完结', color: palette.success },
        ],
        palette,
        legend: true,
        point: false,
        axis: { xLabel: hourLabel },
        tooltip: { title: hourTooltip },
      }),
    [data?.telemetry.instances.series24h, palette],
  );

  const historySpec = useMemo(
    () =>
      makeLineSpec({
        data: history?.points ?? [],
        xField: 'capturedAt',
        series: [{ field: 'healthScore', name: '健康分', color: palette.primary }],
        palette,
        legend: false,
        point: false,
        axis: { xLabel: hourLabel, yLabel: (v) => `${v}` },
        tooltip: { title: hourTooltip, value: (v) => `${v} 分` },
      }),
    [history?.points, palette],
  );

  const backlogSpec = useMemo(
    () =>
      makeAreaSpec({
        data: history?.points ?? [],
        xField: 'capturedAt',
        series: [{ field: 'backlog', name: '积压', color: palette.warning }],
        palette,
        legend: false,
        point: false,
        fillOpacity: 0.18,
        axis: { xLabel: hourLabel },
        tooltip: { title: hourTooltip, value: (v) => `${v} 项` },
      }),
    [history?.points, palette],
  );

  const sortedComponents = useMemo(
    () => [...(data?.components ?? [])].sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status]),
    [data],
  );

  const componentHealth = useMemo(() => {
    let healthy = 0;
    let warning = 0;
    let critical = 0;
    for (const c of data?.components ?? []) {
      if (c.status === 'critical') critical += 1;
      else if (c.status === 'warning') warning += 1;
      else healthy += 1;
    }
    return { healthy, warning, critical };
  }, [data]);

  const taskRows = useMemo(
    () => data?.runtime.taskQueue.map((item) => ({ ...item, rowId: `${item.queue}-${item.taskId}` })) ?? [],
    [data],
  );

  const taskColumns: ColumnProps<WorkflowEngineRuntimeTask>[] = [
    {
      title: '队列',
      dataIndex: 'queue',
      width: 120,
      render: (value) => <Tag color="blue">{WORKFLOW_ENGINE_QUEUE_KEY_LABELS[value as WorkflowEngineQueueKey]}</Tag>,
    },
    { title: 'Task ID', dataIndex: 'taskId', width: 90 },
    {
      title: '实例',
      dataIndex: 'instanceTitle',
      width: 300,
      render: (_value, record) => (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            maxWidth: '100%',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
          }}
        >
          <Typography.Text ellipsis={{ showTooltip: true }} style={{ minWidth: 0, flex: 1 }}>
            {`${record.serialNo ?? `#${record.instanceId}`} · ${record.instanceTitle}`}
          </Typography.Text>
          {onOpenInstanceDiagnostics && (
            <Button
              theme="borderless"
              size="small"
              icon={<Stethoscope size={13} />}
              style={{ flexShrink: 0 }}
              onClick={() => onOpenInstanceDiagnostics(record.instanceId)}
            />
          )}
        </div>
      ),
    },
    {
      title: '节点',
      dataIndex: 'nodeName',
      width: 180,
      render: (_value, record) =>
        `${record.nodeName || record.nodeKey}${record.nodeType ? ` / ${workflowNodeTypeLabel(record.nodeType)}` : ''}`,
    },
    { title: '状态', dataIndex: 'status', width: 100, render: (value) => rawTag(value as string, 'grey') },
    {
      title: '处理人',
      dataIndex: 'assigneeName',
      width: 170,
      render: (value, record) =>
        value ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              maxWidth: '100%',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
            }}
          >
            <UserAvatar name={value as string} avatar={record.assigneeAvatar} semiSize="extra-extra-small" size={20} />
            <Typography.Text ellipsis={{ showTooltip: true }} style={{ minWidth: 0, flex: 1 }}>
              {value as string}
            </Typography.Text>
          </div>
        ) : (
          <span style={{ color: 'var(--semi-color-text-2)' }}>{EMPTY_PLACEHOLDER}</span>
        ),
    },
    {
      title: '触发器',
      dataIndex: 'triggerDispatchStatus',
      width: 110,
      render: (value) =>
        rawTag(value as string | null, value === 'failed' ? 'red' : value === 'retrying' ? 'orange' : 'grey'),
    },
    {
      title: '外部审批',
      dataIndex: 'externalDispatchStatus',
      width: 110,
      render: (value) => rawTag(value as string | null, value === 'failed' ? 'red' : 'grey'),
    },
    dateTimeColumn('超时时间', 'timeoutAt'),
    dateTimeColumn('唤醒时间', 'wakeAt'),
    {
      title: '年龄',
      dataIndex: 'ageMinutes',
      width: 150,
      align: 'right',
      render: (value) => (
        <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}>
          {formatAge(value as number | null)}
        </Typography.Text>
      ),
    },
  ];

  const triggerColumns: ColumnProps<WorkflowEngineTriggerExecution>[] = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    {
      title: '实例',
      dataIndex: 'instanceTitle',
      width: 260,
      render: (value, record) => (
        <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}>
          {`#${record.instanceId} · ${(value as string | null) ?? EMPTY_PLACEHOLDER}`}
        </Typography.Text>
      ),
    },
    { title: '节点', dataIndex: 'nodeName', width: 160, render: (value, record) => value || record.nodeKey },
    { title: '类型', dataIndex: 'triggerType', width: 120 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value) => rawTag(value as string, value === 'failed' ? 'red' : value === 'retrying' ? 'orange' : 'blue'),
    },
    { title: '尝试', dataIndex: 'attempt', width: 80 },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 100,
      align: 'right',
      render: (value) => (value == null ? EMPTY_PLACEHOLDER : `${value}ms`),
    },
    { title: '错误', dataIndex: 'errorMessage', width: 260, render: (value) => renderEllipsis(value as string | null) },
    dateTimeColumn('创建时间', 'createdAt'),
  ];

  const outboxColumns: ColumnProps<WorkflowEngineOutboxEvent>[] = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    { title: '事件', dataIndex: 'eventType', width: 180 },
    {
      title: '实例',
      dataIndex: 'instanceTitle',
      width: 260,
      render: (value, record: WorkflowEngineOutboxEvent) => {
        const title = (value as string | null) ?? EMPTY_PLACEHOLDER;
        const text = record.instanceId != null ? `#${record.instanceId} · ${title}` : title;
        return (
          <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}>
            {text}
          </Typography.Text>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value) => rawTag(value as string, value === 'failed' ? 'red' : value === 'retrying' ? 'orange' : 'blue'),
    },
    { title: '尝试', dataIndex: 'attempts', width: 80 },
    dateTimeColumn('下次重试', 'nextRetryAt'),
    { title: '错误', dataIndex: 'errorMessage', width: 260, render: (value) => renderEllipsis(value as string | null) },
    {
      title: '年龄',
      dataIndex: 'ageMinutes',
      width: 150,
      align: 'right',
      render: (value) => (
        <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}>
          {formatAge(value as number | null)}
        </Typography.Text>
      ),
    },
  ];

  const invalidDefinitionColumns: ColumnProps<WorkflowEngineDefinitionValidationItem>[] = [
    { title: '定义 ID', dataIndex: 'definitionId', width: 100 },
    { title: '名称', dataIndex: 'name', width: 180 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value) => rawTag(value as string, value === 'published' ? 'green' : 'grey'),
    },
    { title: '版本', dataIndex: 'version', width: 80 },
    {
      title: '错误',
      dataIndex: 'errors',
      render: (value) => (Array.isArray(value) ? value.join('；') : EMPTY_PLACEHOLDER),
    },
  ];

  const nodeTypeColumns: ColumnProps<{ type: string; label: string; count: number }>[] = [
    { title: '节点类型', dataIndex: 'label', width: 160 },
    { title: 'Key', dataIndex: 'type', width: 180 },
    { title: '数量', dataIndex: 'count', width: 100, align: 'right' },
  ];

  const listenerColumns: ColumnProps<WorkflowEngineIntrospection['eventBus']['listeners'][number]>[] = [
    { title: '事件类型', dataIndex: 'eventType' },
    { title: '监听器数', dataIndex: 'listenerCount', width: 120, align: 'right' },
  ];

  const recurringJobColumns: ColumnProps<WorkflowEngineIntrospection['telemetry']['recurringJobs'][number]>[] = [
    { title: '任务名', dataIndex: 'name' },
    { title: 'Cron', dataIndex: 'cronExpression', width: 150 },
    dateTimeColumn('下次执行', 'nextRunAt'),
    dateTimeColumn('注册时间', 'registeredAt'),
  ];

  const queueWorkerColumns: ColumnProps<WorkflowEngineIntrospection['scheduler']['systemQueueWorkers'][number]>[] = [
    { title: 'Worker', dataIndex: 'name' },
    dateTimeColumn('注册时间', 'registeredAt'),
  ];

  const wipColumns: ColumnProps<WorkflowEngineIntrospection['scheduler']['wip'][number]>[] = [
    { title: '队列', dataIndex: 'name' },
    { title: '运行中', dataIndex: 'count', width: 100, align: 'right' },
  ];

  if (loading && !data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Skeleton loading placeholder={<Skeleton.Paragraph rows={2} style={{ width: '100%' }} />} active />
        <div className="zx-panel">
          <Skeleton loading placeholder={<Skeleton.Paragraph rows={4} style={{ width: '100%' }} />} active />
        </div>
        <div className="chart-grid">
          <div className="zx-panel">
            <Skeleton loading placeholder={<Skeleton.Image style={{ width: '100%', height: 150 }} />} active />
          </div>
          <div className="zx-panel">
            <Skeleton loading placeholder={<Skeleton.Image style={{ width: '100%', height: 150 }} />} active />
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return <Empty description="暂无引擎内省数据" />;
  }

  const actionSampleColumns: ColumnProps<WorkflowEngineActionSampleJob>[] = [
    { title: 'ID', dataIndex: 'id', width: 84 },
    { title: '类型', dataIndex: 'jobType', width: 116, render: (v: string) => workflowJobTypeLabel(v) },
    {
      title: '状态',
      dataIndex: 'status',
      width: 84,
      render: (v: string) => {
        const m = JOB_STATUS_META[v];
        return m ? <Tag color={m.color}>{m.text}</Tag> : <Tag>{v}</Tag>;
      },
    },
    {
      title: '实例',
      dataIndex: 'instanceId',
      width: 108,
      render: (v: number | null) => <WorkflowInstanceCell size="small" instanceId={v} showSub={false} />,
    },
    { title: '尝试', dataIndex: 'attempts', width: 64 },
    dateTimeColumn('到期时间', 'runAt'),
    {
      title: '最近错误',
      dataIndex: 'lastError',
      render: (v: string | null) =>
        v ? (
          <Typography.Text type="tertiary" size="small" ellipsis={{ showTooltip: true }} style={{ maxWidth: 240 }}>
            {v}
          </Typography.Text>
        ) : (
          <Typography.Text type="tertiary">—</Typography.Text>
        ),
    },
  ];

  const t = data.telemetry;
  const errorRate = t.events.last24h.total > 0 ? (t.events.last24h.failed / t.events.last24h.total) * 100 : 0;
  const prevErrorRate = t.events.prev24h.total > 0 ? (t.events.prev24h.failed / t.events.prev24h.total) * 100 : 0;
  const errorAccent =
    t.triggers.last24h.failed > 0 || errorRate >= 5
      ? palette.danger
      : t.events.last24h.failed > 0 || t.triggers.last24h.retrying > 0
        ? palette.warning
        : undefined;
  const executionQueues = data.queues.filter((q) => q.key !== 'humanTasks' && q.key !== 'timeouts');
  const backlog = executionQueues.reduce((sum, q) => sum + q.ready + q.running, 0);
  const oldestBacklog = executionQueues.reduce<number | null>(
    (acc, q) => (q.ready + q.running > 0 && q.oldestAgeMinutes != null ? Math.max(acc ?? 0, q.oldestAgeMinutes) : acc),
    null,
  );
  const worstQueueRank = executionQueues.reduce((acc, q) => Math.max(acc, STATUS_RANK[q.status]), 0);
  const saturationAccent =
    backlog >= data.thresholds.backlogCritical || worstQueueRank >= 2
      ? palette.danger
      : backlog >= data.thresholds.backlogWarn || worstQueueRank >= 1
        ? palette.warning
        : undefined;
  const stuckInstances = data.runtime.runningWithoutActiveTasks.length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 命令栏 */}
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            height: 32,
          }}
        >
          {data.healthy ? (
            <CheckCircle2 size={16} color="var(--semi-color-success)" />
          ) : (
            <AlertTriangle size={16} color="var(--semi-color-danger)" />
          )}
          <Typography.Text strong>
            {data.healthy ? '引擎状态正常' : criticalCount > 0 ? '引擎存在严重事项' : '引擎存在待关注事项'}
          </Typography.Text>
          <FreshnessLabel generatedAt={data.generatedAt} lastUpdated={lastUpdated} />
        </div>
        <Space wrap align="center">
          {canOperateEngine && (
            <Dropdown
              trigger="click"
              position="bottomRight"
              visible={actionMenuVisible}
              onVisibleChange={setActionMenuVisible}
              render={
                <Dropdown.Menu>
                  {WORKFLOW_ENGINE_ACTION_KEY_OPTIONS.map((item) => (
                    <Dropdown.Item
                      key={item.value}
                      disabled={actionLoading != null}
                      onClick={() => openActionModal(item.value, item.label)}
                    >
                      {item.label}
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              }
            >
              <Button icon={<Wrench size={14} />} loading={actionLoading != null}>
                运维动作
              </Button>
            </Dropdown>
          )}
          {canRecoverInstances && (
            <Button icon={<LifeBuoy size={14} />} onClick={() => setBatchRecoveryVisible(true)}>
              批量恢复
            </Button>
          )}
          <Button icon={<Download size={14} />} onClick={exportReport}>
            导出
          </Button>
          <Select
            value={autoRefresh}
            optionList={AUTO_REFRESH_OPTIONS}
            style={{ width: 116 }}
            onChange={(v) => setAutoRefresh(Number(v))}
          />
          <Select
            value={thresholdMinutes}
            optionList={THRESHOLD_OPTIONS}
            style={{ width: 116 }}
            onChange={(value) => setThresholdMinutes(Number(value))}
          />
          <Button
            type="primary"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={() => void diagnosticsQuery.refetch()}
          >
            刷新
          </Button>
        </Space>
      </div>

      <WorkflowBatchRecoveryModal visible={batchRecoveryVisible} onClose={() => setBatchRecoveryVisible(false)} />

      {actionModal && (
        <Modal
          title={`${actionModal.label} · 恢复补投`}
          visible
          closeOnEsc
          onCancel={() => setActionModal(null)}
          okText="提交补投"
          cancelText="取消"
          onOk={() => void confirmAction()}
          okButtonProps={{
            loading: actionLoading === actionModal.key,
            type: 'warning',
            disabled: !actionPreview || actionReason.trim().length < 2,
          }}
          width={760}
        >
          <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 12 }}>
            {actionPreview && actionPreview.jobTypes.length > 0 && (
              <> 作业类型：{actionPreview.jobTypes.map((jt) => workflowJobTypeLabel(jt)).join(' / ')}。</>
            )}
          </Typography.Text>
          <Input
            placeholder="必填：恢复原因"
            value={actionReason}
            onChange={setActionReason}
            style={{ marginBottom: 12 }}
          />
          <Form
            key={actionFormKey}
            labelPosition="left"
            labelWidth={96}
            initValues={actionFilter}
            onValueChange={(values) => {
              setActionFilter((s) => ({
                instanceId: typeof values.instanceId === 'number' ? values.instanceId : undefined,
                olderThanMinutes: typeof values.olderThanMinutes === 'number' ? values.olderThanMinutes : undefined,
                limit: typeof values.limit === 'number' ? values.limit : s.limit,
              }));
              setActionPreview(null);
            }}
          >
            <Row gutter={16}>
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
                  field="limit"
                  label="单次上限"
                  min={1}
                  max={500}
                  suffix="条"
                  style={{ width: '100%' }}
                />
              </Col>
            </Row>
          </Form>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', margin: '4px 0 12px' }}>
            <Button
              size="small"
              theme="light"
              loading={actionPreviewLoading}
              onClick={() => void previewAction(actionModal.key, actionFilter)}
            >
              预览数据
            </Button>
            {actionPreview && (
              <Typography.Text type="tertiary" size="small">
                待恢复 <b>{Math.min(actionPreview.matched, actionPreview.limit)}</b> / 匹配 {actionPreview.matched} 条
                （到期 {actionPreview.duePending} · 租约失效 {actionPreview.stuckRunning}）
                {actionPreview.scheduledLater > 0 && ` · 未到期 ${actionPreview.scheduledLater}`}
                {actionPreview.matched > actionPreview.limit && '（超上限部分待后续补投）'}
              </Typography.Text>
            )}
          </div>
          {actionPreview &&
            (actionPreview.sample.length > 0 ? (
              <ConfigurableTable<WorkflowEngineActionSampleJob>
                bordered
                columnSettings={false}
                size="small"
                columns={actionSampleColumns}
                dataSource={actionPreview.sample}
                rowKey="id"
                pagination={false}
                scroll={{ y: 260 }}
              />
            ) : (
              <Empty description="按当前条件没有待处理的作业" style={{ padding: 16 }} />
            ))}
        </Modal>
      )}

      {/* 概览 Hero：健康分 + 黄金信号 */}
      <div className="zx-panel">
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <Popover content={<ScoreBreakdown data={data} palette={palette} />} position="rightTop" showArrow>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8,
                width: 188,
                cursor: 'help',
              }}
            >
              <HealthRadial score={t.healthScore} palette={palette} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 18px', width: '100%' }}>
                <MicroStat
                  label="严重事项"
                  value={criticalCount}
                  color={criticalCount > 0 ? palette.danger : undefined}
                />
                <MicroStat
                  label="警告事项"
                  value={warningCount}
                  color={warningCount > 0 ? palette.warning : undefined}
                />
                <MicroStat label="运行实例" value={data.runtime.runningInstances} />
                <MicroStat label="事件监听器" value={data.eventBus.totalListenerCount} />
              </div>
            </div>
          </Popover>
          <div style={{ flex: '1 1 520px', minWidth: 0 }}>
            <StatGrid minItemWidth={160} gap={12}>
              <GoldenTile
                icon={<TrendingUp size={15} color="var(--semi-color-primary)" />}
                label="吞吐 · Traffic"
                value={t.events.uniqueEvents24h}
                delta={<DeltaChip current={t.events.last24h.total} prev={t.events.prev24h.total} palette={palette} />}
                sub={`近 1h ${t.events.last1h.total} · 实例发起 ${t.instances.createdLast24h}`}
              />
              <GoldenTile
                icon={<AlertTriangle size={15} color={errorAccent ?? 'var(--semi-color-text-2)'} />}
                label="错误 · Errors"
                value={`${errorRate.toFixed(1)}%`}
                accent={errorAccent}
                delta={<DeltaChip current={errorRate} prev={prevErrorRate} invert palette={palette} suffix="pp" />}
                sub={`事件失败 ${t.events.last24h.failed} · 触发失败 ${t.triggers.last24h.failed} · 重试 ${t.triggers.last24h.retrying}`}
              />
              <GoldenTile
                icon={<Timer size={15} color="var(--semi-color-primary)" />}
                label="延迟 · Latency"
                value={formatDurationMs(t.events.avgLatencyMs)}
                sub={`P95 ${formatDurationMs(t.events.p95LatencyMs)} · P99 ${formatDurationMs(t.events.p99LatencyMs)} · Apdex ${t.apdex.score != null ? t.apdex.score.toFixed(2) : EMPTY_PLACEHOLDER}（T=${formatDurationMs(t.apdex.thresholdMs)}）`}
              />
              <GoldenTile
                icon={<Layers size={15} color={saturationAccent ?? 'var(--semi-color-text-2)'} />}
                label="饱和度 · Saturation"
                value={backlog}
                accent={saturationAccent}
                sub={`最老 ${formatAge(oldestBacklog)} · 待重放 ${t.events.pendingRetry} · 无任务实例 ${stuckInstances}`}
              />
            </StatGrid>
          </div>
        </div>
      </div>

      <div className="zx-panel">
        <SectionTitle
          icon={
            <AlertTriangle
              size={16}
              color={data.issues.length > 0 ? 'var(--semi-color-warning)' : 'var(--semi-color-success)'}
            />
          }
          title="活动问题"
          desc={data.issues.length > 0 ? `严重 ${criticalCount} · 警告 ${warningCount}` : '运行时巡检'}
          extra={
            <Tag color={criticalCount > 0 ? 'red' : warningCount > 0 ? 'orange' : 'green'}>{data.issues.length}</Tag>
          }
        />
        <IssuesPanel
          issues={data.issues}
          components={data.components}
          onOpenInstanceDiagnostics={onOpenInstanceDiagnostics}
        />
      </div>
      <Typography.Paragraph type="tertiary">
        {data.scope === 'platform' ? '平台范围' : '业务授权范围'} · {data.ruleVersion} · 唯一事件{' '}
        {t.events.uniqueEvents24h} / 投递 {t.events.deliveries24h} / 尝试 {t.events.attempts24h} · 问题{' '}
        {data.completeness.issuesTotal}，展示 {data.completeness.issuesReturned}
        {data.completeness.truncated ? '（明细采样，摘要完整）' : ''}
      </Typography.Paragraph>
      {/* 趋势：事件吞吐 + 实例生命周期 */}
      <div className="chart-grid">
        <div className="zx-panel">
          <SectionTitle
            icon={<Zap size={16} color="var(--semi-color-primary)" />}
            title="消费者投递趋势"
            desc="近 24h 投递成功 / 失败（按小时）"
          />
          <AreaChart {...eventTrendSpec} options={chartOptions} height={150} />
        </div>
        <div className="zx-panel">
          <SectionTitle
            icon={<Workflow size={16} color="var(--semi-color-primary)" />}
            title="实例生命周期趋势"
            desc="近 24h 发起 / 完结（按小时）"
          />
          <LineChart {...instanceTrendSpec} options={chartOptions} height={150} />
        </div>
      </div>

      {/* 健康趋势历史 */}
      <div className="zx-panel">
        <SectionTitle
          icon={<GaugeCircle size={16} color="var(--semi-color-primary)" />}
          title="健康趋势"
          desc="健康分与队列积压随时间变化（平台级采集）"
          extra={
            <Select
              value={historyHours}
              optionList={HISTORY_RANGE_OPTIONS}
              style={{ width: 128 }}
              size="small"
              onChange={(v) => setHistoryHours(Number(v))}
            />
          }
        />
        {history && history.points.length > 0 ? (
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 380px', minWidth: 300 }}>
              <Typography.Text type="tertiary" size="small">
                健康分（0-100）
              </Typography.Text>
              <LineChart {...historySpec} options={chartOptions} height={150} />
            </div>
            <div style={{ flex: '1 1 380px', minWidth: 300 }}>
              <Typography.Text type="tertiary" size="small">
                队列积压
              </Typography.Text>
              <AreaChart {...backlogSpec} options={chartOptions} height={150} />
            </div>
          </div>
        ) : (
          <Empty description="暂无健康历史，定时采集任务运行后将逐步生成趋势" style={{ padding: 24 }} />
        )}
      </div>

      {/* 活动问题 */}

      {/* 队列饱和度 */}
      <div className="zx-panel">
        <SectionTitle
          icon={<Layers size={16} color="var(--semi-color-primary)" />}
          title="队列饱和度"
          desc="各内部队列积压构成与最老等待"
          extra={
            <Typography.Text type="tertiary" size="small">
              总积压 {backlog} · 阈值 {data.thresholds.backlogWarn}/{data.thresholds.backlogCritical}
            </Typography.Text>
          }
        />
        <QueueSaturation queues={data.queues} palette={palette} />
      </div>

      {/* 延迟分布 + Apdex */}
      <div className="chart-grid">
        <div className="zx-panel">
          <SectionTitle
            icon={<Timer size={16} color="var(--semi-color-primary)" />}
            title="事件处理延迟分布"
            desc={`P95 ${formatDurationMs(t.events.p95LatencyMs)} · P99 ${formatDurationMs(t.events.p99LatencyMs)}`}
          />
          <HistogramBars buckets={t.events.latencyHistogram} color={palette.primary} />
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--semi-color-border)' }}>
            <ApdexBar data={data} palette={palette} />
          </div>
        </div>
        <div className="zx-panel">
          <SectionTitle
            icon={<Zap size={16} color="var(--semi-color-primary)" />}
            title="触发器耗时分布"
            desc={`均值 ${formatDurationMs(t.triggers.avgDurationMs)} · P95 ${formatDurationMs(t.triggers.p95DurationMs)} · P99 ${formatDurationMs(t.triggers.p99DurationMs)}`}
          />
          <HistogramBars buckets={t.triggers.durationHistogram} color={palette.active} />
        </div>
      </div>

      {/* 组件健康矩阵 */}
      <div className="zx-panel">
        <SectionTitle
          icon={<GaugeCircle size={16} color="var(--semi-color-primary)" />}
          title="组件健康矩阵"
          desc="引擎子系统状态（严重优先）"
          extra={
            <Space spacing={12}>
              <Typography.Text size="small" style={{ color: palette.success }}>
                正常 {componentHealth.healthy}
              </Typography.Text>
              {componentHealth.warning > 0 && (
                <Typography.Text size="small" style={{ color: palette.warning }}>
                  关注 {componentHealth.warning}
                </Typography.Text>
              )}
              {componentHealth.critical > 0 && (
                <Typography.Text size="small" style={{ color: palette.danger }}>
                  严重 {componentHealth.critical}
                </Typography.Text>
              )}
            </Space>
          }
        />
        <List
          dataSource={sortedComponents}
          size="small"
          renderItem={(component) => ComponentHealthItem(component, palette)}
        />
      </div>

      {/* 运行时明细 */}
      <Tabs collapsible="auto" type="line">
        <TabPane tab={`队列任务 ${data.runtime.taskQueue.length}`} itemKey="tasks">
          <ConfigurableTable<WorkflowEngineRuntimeTask>
            bordered
            columnSettings={false}
            columns={taskColumns}
            dataSource={taskRows}
            rowKey="rowId"
            pagination={false}
            empty="暂无内部队列任务"
          />
        </TabPane>
        <TabPane tab={`领域事件 Outbox ${data.runtime.outboxEvents.length}`} itemKey="outbox">
          <ConfigurableTable<WorkflowEngineOutboxEvent>
            bordered
            columnSettings={false}
            columns={outboxColumns}
            dataSource={data.runtime.outboxEvents}
            rowKey="id"
            pagination={false}
            empty="暂无待处理领域事件"
          />
        </TabPane>
        <TabPane tab={`触发器 ${data.runtime.triggerExecutions.length}`} itemKey="triggers">
          <ConfigurableTable<WorkflowEngineTriggerExecution>
            bordered
            columnSettings={false}
            columns={triggerColumns}
            dataSource={data.runtime.triggerExecutions}
            rowKey="id"
            pagination={false}
            empty="暂无异常触发器执行"
          />
        </TabPane>
        <TabPane tab="定义校验" itemKey="definitions">
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
            <ConfigurableTable<WorkflowEngineDefinitionValidationItem>
              bordered
              columnSettings={false}
              columns={invalidDefinitionColumns}
              dataSource={data.definitions.invalidDefinitions}
              rowKey="definitionId"
              pagination={false}
              empty="流程定义均通过当前引擎校验"
            />
            <ConfigurableTable<{ type: string; label: string; count: number }>
              bordered
              columnSettings={false}
              columns={nodeTypeColumns}
              dataSource={nodeTypeRows}
              rowKey="type"
              pagination={false}
              empty="暂无节点统计"
            />
          </div>
        </TabPane>
        <TabPane tab="事件与调度" itemKey="scheduler">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <section>
              <SectionTitle
                icon={<Zap size={16} color="var(--semi-color-primary)" />}
                title={`事件监听器 ${data.eventBus.listeners.length}`}
                desc="事件总线订阅"
              />
              <ConfigurableTable
                bordered
                columnSettings={false}
                columns={listenerColumns}
                dataSource={data.eventBus.listeners}
                rowKey="eventType"
                pagination={false}
                empty="暂无事件监听器"
              />
            </section>
            <section>
              <SectionTitle
                icon={<TimerReset size={16} color="var(--semi-color-primary)" />}
                title={`系统周期任务 ${data.telemetry.recurringJobs.length}`}
              />
              <ConfigurableTable
                bordered
                columnSettings={false}
                columns={recurringJobColumns}
                dataSource={data.telemetry.recurringJobs}
                rowKey="name"
                pagination={false}
                empty="暂无系统周期任务"
              />
            </section>
            <section>
              <SectionTitle
                icon={<Layers size={16} color="var(--semi-color-primary)" />}
                title={`系统队列 Worker ${data.scheduler.systemQueueWorkers.length}`}
              />
              <ConfigurableTable
                bordered
                columnSettings={false}
                columns={queueWorkerColumns}
                dataSource={data.scheduler.systemQueueWorkers}
                rowKey="name"
                pagination={false}
                empty="暂无系统队列 Worker"
              />
            </section>
            <section>
              <SectionTitle
                icon={<Activity size={16} color="var(--semi-color-primary)" />}
                title={`运行中 Job ${data.scheduler.wip.length}`}
              />
              <ConfigurableTable
                bordered
                columnSettings={false}
                columns={wipColumns}
                dataSource={data.scheduler.wip}
                rowKey="name"
                pagination={false}
                empty="暂无运行中 Job"
              />
            </section>
          </div>
        </TabPane>
        <TabPane tab="原始快照" itemKey="raw">
          {renderJsonBlock(data)}
        </TabPane>
      </Tabs>
    </div>
  );
}
