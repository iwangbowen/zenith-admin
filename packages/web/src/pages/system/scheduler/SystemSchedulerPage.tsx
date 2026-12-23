import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Col,
  Descriptions,
  Form,
  Modal,
  Row,
  Space,
  TabPane,
  Tabs,
  Tag,
  Toast,
  Typography,
  withField,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { SystemSchedulerAlertChannel } from '@zenith/shared/chat';
import { enumValueOf } from '@zenith/shared/core';
import type {
  SystemSchedulerNode,
  SystemSchedulerRun,
  SystemSchedulerRunStatus,
  SystemSchedulerTask,
  SystemSchedulerTaskType,
  SystemSchedulerTriggerType,
} from '@zenith/shared/platform';
import {
  PROCESS_ROLE_LABELS,
  SYSTEM_SCHEDULER_ALERT_FILTERS,
  SYSTEM_SCHEDULER_RUN_STATUSES,
  SYSTEM_SCHEDULER_TASK_TYPES,
  SYSTEM_SCHEDULER_TRIGGER_TYPES,
  systemSchedulerRunSortFields,
} from '@zenith/shared/platform';
import { NOTIFY_CHANNEL_LABELS, NOTIFY_CHANNEL_OPTIONS } from '@zenith/shared/messaging';
import UserSelect from '@/components/UserSelect';
import { SearchToolbar } from '@/components/SearchToolbar';
import AppModal from '@/components/AppModal';
import ModalFooter from '@/components/ModalFooter';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';
import { useListSearch } from '@/hooks/useListSearch';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { formatDateTime, formatDateTimeRangeForApi } from '@/utils/date';
import { formatDurationMs as formatDuration } from '@/utils/format';
import {
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  dateTimeColumn,
  overflowTagColumn,
  renderCodeEllipsis,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { dateTimeSorter, numberSorter } from '@/utils/table-sorters';
import {
  systemSchedulerKeys,
  useAcknowledgeSystemSchedulerAlert,
  useCleanupSystemSchedulerRuns,
  useRunSystemSchedulerTask,
  useSaveSystemSchedulerTaskConfig,
  useSystemSchedulerNodes,
  useSystemSchedulerRunDetail,
  useSystemSchedulerRuns,
  useSystemSchedulerTasks,
} from '@/hooks/queries/system-scheduler';
import { FilterSelect, KeywordInput, StatusSelect, DateRangeFilter } from '@/components/search-filters';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { confirmDanger } from '@/utils/confirm';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { ClearLogsButtons } from '@/components/logs/ClearLogsControl';
import { clearLogsTarget } from '@/hooks/useClearLogs';
type TabKey = 'tasks' | 'runs' | 'nodes';

interface TaskSearchParams {
  keyword: string;
  module?: string;
  taskType?: string;
  status?: string;
}

interface RunSearchParams {
  taskName?: string;
  taskType?: string;
  triggerType?: string;
  status?: string;
  alertStatus?: string;
  timeRange: [Date, Date] | null;
}

interface TaskConfigForm {
  enabled: boolean;
  logRetentionDays: number;
  logRetentionRuns: number;
  timeoutMs: number | null;
  failureAlertThreshold: number;
  alertEnabled: boolean;
  alertChannels: SystemSchedulerAlertChannel[];
  alertUserIds: number[];
  alertEmailsText: string;
  alertWebhookUrl: string | null;
  manualSingleton: boolean;
}

type SchedulerTaskConfigRecord = SystemSchedulerTask & { id: number };

interface SaveTaskConfigPayload {
  name: string;
  values: {
    enabled: boolean;
    logRetentionDays: number;
    logRetentionRuns: number;
    timeoutMs: number | null;
    failureAlertThreshold: number;
    alertEnabled: boolean;
    alertChannels: SystemSchedulerAlertChannel[];
    alertUserIds: number[];
    alertEmails: string[];
    alertWebhookUrl: string | null;
    manualSingleton: boolean;
  };
}

const defaultTaskSearch: TaskSearchParams = { keyword: '', module: undefined, taskType: undefined, status: undefined };
const defaultRunSearch: RunSearchParams = {
  taskName: undefined,
  taskType: undefined,
  triggerType: undefined,
  status: undefined,
  alertStatus: undefined,
  timeRange: null,
};
const FormUserSelect = withField(UserSelect);
const EMPTY_TASKS: SystemSchedulerTask[] = [];
const lastDurationSorter = numberSorter<SystemSchedulerTask>((task) => task.lastDurationMs);
const lastAlertSorter = dateTimeSorter<SystemSchedulerTask>((task) => task.lastAlertAt);

const taskTypeMap = {
  recurring: { label: '周期任务', color: 'blue' },
  queue: { label: '队列 Worker', color: 'cyan' },
} as const satisfies Record<SystemSchedulerTaskType, { label: string; color: 'blue' | 'cyan' }>;

const runStatusMap = {
  running: { label: '运行中', color: 'blue' },
  success: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
} as const satisfies Record<SystemSchedulerRunStatus, { label: string; color: 'blue' | 'green' | 'red' }>;

const triggerTypeMap = {
  schedule: { label: '自动调度', color: 'blue' },
  manual: { label: '手动执行', color: 'orange' },
  queue: { label: '队列触发', color: 'cyan' },
} as const satisfies Record<SystemSchedulerTriggerType, { label: string; color: 'blue' | 'orange' | 'cyan' }>;

const alertChannelMap: Record<SystemSchedulerAlertChannel, string> = NOTIFY_CHANNEL_LABELS;

function statusTag(status: SystemSchedulerRunStatus | null) {
  if (!status) return <Typography.Text type="tertiary">未运行</Typography.Text>;
  const item = runStatusMap[status];
  return <Tag color={item.color}>{item.label}</Tag>;
}

function renderQueue(record: SystemSchedulerTask) {
  if (record.queueTotalCount === 0 && record.queueActiveCount === 0 && record.queueQueuedCount === 0) {
    return <Typography.Text type="tertiary">空闲</Typography.Text>;
  }
  return (
    <Space wrap spacing={4}>
      <Tag color="blue">待 {record.queueQueuedCount}</Tag>
      <Tag color="cyan">跑 {record.queueActiveCount}</Tag>
      <Tag color="orange">延 {record.queueDeferredCount}</Tag>
      {record.queueFailedCount > 0 && <Tag color="red">败 {record.queueFailedCount}</Tag>}
    </Space>
  );
}

function renderNode(hostname: string | null, pid: number | null) {
  if (!hostname && !pid) return EMPTY_PLACEHOLDER;
  return `${hostname ?? EMPTY_PLACEHOLDER}${pid ? ` / ${pid}` : ''}`;
}

export default function SystemSchedulerPage() {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const [activeTab, setActiveTab] = useUrlTabState(['tasks', 'runs', 'nodes'] as const, 'tasks');
  const [taskSearch, setTaskSearch] = useState<TaskSearchParams>(defaultTaskSearch);
  const runSearch = useListSearch<RunSearchParams>({
    urlKey: 'run',
    defaults: defaultRunSearch,
    listKey: systemSchedulerKeys.runs,
    pageSize: 20,
  });
  useListDeepLink(['keyword', 'status', 'taskName'], (params) => {
    if (params.keyword) setTaskSearch({ ...defaultTaskSearch, keyword: params.keyword });
    if (params.status || params.taskName)
      runSearch.applySearch({
        ...defaultRunSearch,
        status: enumValueOf(SYSTEM_SCHEDULER_RUN_STATUSES, params.status),
        taskName: params.taskName,
      });
  });
  const { page, pageSize, buildPagination, submittedParams: submittedRunSearch } = runSearch;
  const [detailRun, setDetailRun] = useState<SystemSchedulerRun | null>(null);
  const {
    page: nodesPage,
    pageSize: nodesPageSize,
    buildPagination: buildNodesPagination,
  } = usePagination({ pageSize: 10, urlKey: 'nodes' });
  const tasksQuery = useSystemSchedulerTasks();
  // 已提交筛选 → 契约查询参数：只映射一次
  const runFilterQuery = useFilterQuery({
    taskName: submittedRunSearch.taskName,
    taskType: enumValueOf(SYSTEM_SCHEDULER_TASK_TYPES, submittedRunSearch.taskType),
    triggerType: enumValueOf(SYSTEM_SCHEDULER_TRIGGER_TYPES, submittedRunSearch.triggerType),
    status: enumValueOf(SYSTEM_SCHEDULER_RUN_STATUSES, submittedRunSearch.status),
    alertStatus: enumValueOf(SYSTEM_SCHEDULER_ALERT_FILTERS, submittedRunSearch.alertStatus),
    ...formatDateTimeRangeForApi(submittedRunSearch.timeRange),
  });

  const {
    sort: runSort,
    sortColumn: runSortColumn,
    changeSort: changeRunSort,
  } = useServerTableSort(systemSchedulerRunSortFields, {
    urlKey: 'list',
    defaultSort: { sortBy: 'startedAt', sortOrder: 'desc' },
  });
  const runsQuery = useSystemSchedulerRuns({ page, pageSize, ...runFilterQuery, ...runSort }, activeTab === 'runs');
  const nodesQuery = useSystemSchedulerNodes({ page: nodesPage, pageSize: nodesPageSize }, activeTab === 'nodes');
  const detailQuery = useSystemSchedulerRunDetail(detailRun?.id, detailRun != null);
  const runTaskMutation = useRunSystemSchedulerTask();
  const saveConfigMutation = useSaveSystemSchedulerTaskConfig();
  const configModal = useEditModal<SchedulerTaskConfigRecord, TaskConfigForm, SaveTaskConfigPayload>({
    save: {
      // 策略接口返回持久化的策略记录而非任务行；弹窗只借 useEditModal 编排提交与关闭，不消费返回值
      mutateAsync: ({ values }) =>
        saveConfigMutation.mutateAsync({
          params: { name: values.name },
          body: values.values,
        }) as unknown as Promise<SchedulerTaskConfigRecord>,
      isPending: saveConfigMutation.isPending,
    },
    toValues: (task) => ({
      enabled: task.enabled,
      logRetentionDays: task.logRetentionDays,
      logRetentionRuns: task.logRetentionRuns,
      timeoutMs: task.timeoutMs,
      failureAlertThreshold: task.failureAlertThreshold,
      alertEnabled: task.alertEnabled,
      alertChannels: task.alertChannels?.length ? task.alertChannels : ['inapp'],
      alertUserIds: task.alertUserIds ?? [],
      alertEmailsText: (task.alertEmails ?? []).join('\n'),
      alertWebhookUrl: task.alertWebhookUrl,
      manualSingleton: task.manualSingleton,
    }),
    beforeSave: (values, { editing }) => {
      const alertEmails = values.alertEmailsText
        ? values.alertEmailsText
            .split(/[\n,;，；]/)
            .map((item) => item.trim())
            .filter(Boolean)
        : [];
      return {
        name: editing?.name ?? '',
        values: {
          enabled: editing?.taskType === 'queue' ? true : Boolean(values.enabled),
          logRetentionDays: Number(values.logRetentionDays),
          logRetentionRuns: Number(values.logRetentionRuns),
          timeoutMs: values.timeoutMs ? Number(values.timeoutMs) : null,
          failureAlertThreshold: Number(values.failureAlertThreshold),
          alertEnabled: Boolean(values.alertEnabled),
          alertChannels: values.alertChannels?.length ? values.alertChannels : ['inapp'],
          alertUserIds: values.alertUserIds ?? [],
          alertEmails,
          alertWebhookUrl: values.alertWebhookUrl?.trim() || null,
          manualSingleton: editing?.allowManualRun ? Boolean(values.manualSingleton) : false,
        },
      };
    },
    successMessage: () => '策略已保存',
    labelWidth: 130,
  });
  const configTask = configModal.editing;
  const ackAlertMutation = useAcknowledgeSystemSchedulerAlert();
  const cleanupRunsMutation = useCleanupSystemSchedulerRuns();
  const tasks = tasksQuery.data ?? EMPTY_TASKS;
  const runningTaskName = runTaskMutation.isPending ? (runTaskMutation.variables?.params.name ?? null) : null;

  const canRun = hasPermission('system:scheduler:run');
  const canConfig = hasPermission('system:scheduler:config');
  const canCleanup = hasPermission('system:scheduler:cleanup');
  const canAckAlert = hasPermission('system:scheduler:alert');

  useEffect(() => {
    if (detailRun && detailQuery.data && detailRun !== detailQuery.data) setDetailRun(detailQuery.data);
  }, [detailQuery.data, detailRun]);

  const moduleOptions = useMemo(() => {
    const modules = Array.from(new Set(tasks.map((item) => item.module))).sort((a, b) =>
      a.localeCompare(b, 'zh-Hans-CN'),
    );
    return modules.map((module) => ({ value: module, label: module }));
  }, [tasks]);

  const taskOptions = useMemo(() => tasks.map((item) => ({ value: item.name, label: item.title })), [tasks]);

  // 任务标题 / 标识 / 说明支持拼音首字母 / 全拼；pinyinReady 仅作为重算信号
  const pinyinReady = usePinyinReady();
  const filteredTasks = useMemo(() => {
    const keyword = taskSearch.keyword.trim();
    return tasks.filter((item) => {
      const matchedKeyword =
        !keyword ||
        textMatches(item.title, keyword) ||
        textMatches(item.name, keyword) ||
        textMatches(item.description ?? '', keyword);
      const matchedModule = !taskSearch.module || item.module === taskSearch.module;
      const matchedType = !taskSearch.taskType || item.taskType === taskSearch.taskType;
      const matchedStatus = !taskSearch.status || item.lastRunStatus === taskSearch.status;
      return matchedKeyword && matchedModule && matchedType && matchedStatus;
    });
    // oxlint-disable-next-line react/exhaustive-deps
  }, [taskSearch, tasks, pinyinReady]);

  const handleRunTask = (record: SystemSchedulerTask) => {
    Modal.confirm({
      title: '立即执行系统任务',
      content: `确定要投递「${record.title}」到后台执行吗？`,
      okText: '执行',
      onOk: async () => {
        const data = await runTaskMutation.mutateAsync({ params: { name: record.name } });
        Toast.success(data.message || '任务已投递后台执行');
      },
    });
  };

  const openTaskRuns = (record: SystemSchedulerTask) => {
    runSearch.applySearch({ ...defaultRunSearch, taskName: record.name });
    setActiveTab('runs');
  };

  const openTaskConfig = (record: SystemSchedulerTask) => {
    configModal.openEdit({ ...record, id: 0 });
  };

  const openRunDetail = (record: SystemSchedulerRun) => {
    setDetailRun(record);
  };

  const handleAcknowledgeAlert = async (record = detailRun) => {
    if (!record?.alertMessage) return;
    Modal.confirm({
      title: '确认系统调度告警',
      content: `确认已处理运行日志 #${record.id} 的告警吗？`,
      okText: '确认',
      onOk: async () => {
        const data = await ackAlertMutation.mutateAsync({ params: { id: record.id }, body: { note: null } });
        Toast.success('告警已确认');
        setDetailRun(data);
      },
    });
  };

  const handleCleanupRuns = (days: number) => {
    confirmDanger({
      title: `清除${clearLogsTarget(days, '运行日志')}`,
      content: `将清除${runFilterQuery.taskName ? '当前已查询任务' : '所有任务'}${days === 0 ? '的全部已结束运行日志' : clearLogsTarget(days, '运行日志')}。运行中记录保留，其他列表筛选条件不影响清除范围。此操作不可恢复。`,
      okText: '确认清除',
      onOk: async () => {
        const data = await cleanupRunsMutation.mutateAsync({ query: { taskName: runFilterQuery.taskName, days } });
        Toast.success(data.message);
        setDetailRun(null);
        runSearch.resetPage();
      },
    });
  };

  const taskColumns: ColumnProps<SystemSchedulerTask>[] = [
    {
      title: '任务标题',
      dataIndex: 'title',
      width: 200,
      fixed: 'left',
      render: (v: string) => (
        <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
          {v}
        </Typography.Text>
      ),
    },
    {
      title: '任务标识',
      dataIndex: 'name',
      width: 320,
      fixed: 'left',
      render: renderCodeEllipsis,
    },
    { title: '模块', dataIndex: 'module', width: 140, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'taskType',
      width: 120,
      render: (value: SystemSchedulerTaskType) => (
        <Tag color={taskTypeMap[value].color}>{taskTypeMap[value].label}</Tag>
      ),
    },
    {
      title: '调度',
      dataIndex: 'cronExpression',
      width: 170,
      render: (_: unknown, record) =>
        record.taskType === 'recurring' ? (
          <Typography.Text code>{record.cronExpression}</Typography.Text>
        ) : (
          <Typography.Text type="tertiary">队列消费</Typography.Text>
        ),
    },
    dateTimeColumn('下次执行', 'nextRunAt', { sortable: true }),
    { title: '最近状态', dataIndex: 'lastRunStatus', width: 120, render: statusTag },
    {
      title: '最近耗时',
      dataIndex: 'lastDurationMs',
      sorter: lastDurationSorter,
      width: 120,
      align: 'right',
      render: formatDuration,
    },
    {
      title: '队列',
      align: 'right',
      dataIndex: 'queueTotalCount',
      width: 230,
      render: (_: unknown, record) => renderQueue(record),
    },
    {
      title: '告警',
      dataIndex: 'alertCount',
      width: 90,
      render: (_: unknown, record) =>
        record.lastAlertMessage ? (
          <Tag color="red" prefixIcon={<AlertTriangle size={12} />}>
            {record.alertCount}
          </Tag>
        ) : (
          <Tag color="grey">无</Tag>
        ),
    },
    {
      title: '告警渠道',
      dataIndex: 'alertChannels',
      width: 140,
      render: (_: unknown, record) => {
        const text = record.alertEnabled
          ? record.alertChannels.map((item) => alertChannelMap[item]).join(' / ')
          : '未启用';
        return (
          <Typography.Text
            ellipsis={{ showTooltip: true }}
            type="tertiary"
            size="small"
            style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}
          >
            {text}
          </Typography.Text>
        );
      },
    },
    {
      title: '最近告警',
      dataIndex: 'lastAlertMessage',
      sorter: lastAlertSorter,
      minWidth: 280,
      render: (message: string | null, task) => {
        const summary = [formatDateTime(task.lastAlertAt), message].filter(Boolean).join(' · ');
        return summary ? renderEllipsis(summary) : EMPTY_PLACEHOLDER;
      },
    },
    {
      title: '留存策略',
      align: 'right',
      dataIndex: 'logRetentionDays',
      width: 150,
      render: (_: unknown, record) => `${record.logRetentionDays} 天 / ${record.logRetentionRuns} 条`,
    },
    {
      title: '阈值',
      dataIndex: 'timeoutMs',
      width: 210,
      render: (_: unknown, record) => (
        <Typography.Text
          ellipsis={{ showTooltip: true }}
          size="small"
          style={{ maxWidth: '100%', whiteSpace: 'nowrap' }}
        >
          {`失败 ${record.failureAlertThreshold} 次 / ${record.timeoutMs ? formatDuration(record.timeoutMs) : '无超时阈值'}`}
        </Typography.Text>
      ),
    },
    {
      title: '注册节点',
      dataIndex: 'registeredHostname',
      width: 220,
      render: (_: unknown, record) => renderEllipsis(renderNode(record.registeredHostname, record.registeredPid)),
    },
    {
      title: '运行次数',
      align: 'right',
      dataIndex: 'totalRuns',
      width: 130,
      render: (_: unknown, record) => `${record.totalRuns} / 失败 ${record.failedCount}`,
    },
    { title: '最近信息', dataIndex: 'lastRunMessage', width: 280, render: renderEllipsis },
    {
      title: '启用',
      dataIndex: 'enabled',
      width: 100,
      fixed: 'right',
      render: (_: unknown, record) =>
        record.taskType === 'queue' ? (
          <Tag color="cyan">Worker</Tag>
        ) : (
          <Tag color={record.enabled ? 'green' : 'grey'}>{record.enabled ? '启用' : '停用'}</Tag>
        ),
    },
    createOperationColumn<SystemSchedulerTask>({
      width: 210,
      desktopInlineKeys: ['run', 'logs', 'config'],
      actions: (record) => [
        {
          key: 'run',
          label: '执行',
          type: 'primary',
          loading: runningTaskName === record.name,
          disabled:
            record.taskType !== 'recurring' || !record.enabled || !record.allowManualRun || !canRun || record.running,
          disabledReason:
            record.taskType !== 'recurring'
              ? '队列 Worker 不支持手动执行'
              : !record.enabled
                ? '任务已停用'
                : !record.allowManualRun
                  ? '该任务未开放手动执行'
                  : record.running
                    ? '任务正在运行'
                    : '缺少执行权限',
          onClick: () => handleRunTask(record),
        },
        { key: 'logs', label: '日志', onClick: () => openTaskRuns(record) },
        {
          key: 'config',
          label: '策略',
          disabled: !canConfig,
          disabledReason: '缺少配置权限',
          onClick: () => openTaskConfig(record),
        },
      ],
    }),
  ];

  const runColumns: ColumnProps<SystemSchedulerRun>[] = [
    {
      title: '任务标题',
      dataIndex: 'taskTitle',
      width: 200,
      fixed: 'left',
      render: (v: string) => (
        <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
          {v}
        </Typography.Text>
      ),
    },
    {
      title: '任务标识',
      dataIndex: 'taskName',
      width: 320,
      fixed: 'left',
      render: renderCodeEllipsis,
    },
    { title: '模块', dataIndex: 'module', width: 140, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'taskType',
      width: 120,
      render: (value: SystemSchedulerTaskType) => (
        <Tag color={taskTypeMap[value].color}>{taskTypeMap[value].label}</Tag>
      ),
    },
    {
      title: '触发',
      dataIndex: 'triggerType',
      width: 120,
      render: (value: SystemSchedulerTriggerType) => (
        <Tag color={triggerTypeMap[value].color}>{triggerTypeMap[value].label}</Tag>
      ),
    },
    { title: '状态', dataIndex: 'status', width: 110, render: (value: SystemSchedulerRunStatus) => statusTag(value) },
    { ...dateTimeColumn('开始时间', 'startedAt'), ...runSortColumn('startedAt') },
    { ...dateTimeColumn('结束时间', 'endedAt'), ...runSortColumn('endedAt') },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 110,
      align: 'right',
      ...runSortColumn('durationMs'),
      render: formatDuration,
    },
    {
      title: '执行节点',
      dataIndex: 'nodeHostname',
      width: 240,
      render: (_: unknown, record) => renderEllipsis(renderNode(record.nodeHostname, record.nodePid)),
    },
    { title: 'Job ID', dataIndex: 'jobId', width: 220, render: renderEllipsis },
    {
      title: '告警信息',
      dataIndex: 'alertMessage',
      width: 200,
      render: (v: string | null) => (v ? renderEllipsis(v) : <Typography.Text type="tertiary">无</Typography.Text>),
    },
    {
      title: '确认状态',
      dataIndex: 'alertAckAt',
      width: 90,
      render: (_: unknown, record) => {
        if (!record.alertMessage) return EMPTY_PLACEHOLDER;
        return <Tag color={record.alertAckAt ? 'green' : 'red'}>{record.alertAckAt ? '已确认' : '未确认'}</Tag>;
      },
    },
    {
      title: '输出',
      dataIndex: 'resultMessage',
      minWidth: 320,
      render: (_: unknown, record) => renderEllipsis(record.errorMessage ?? record.resultMessage),
    },
    createOperationColumn<SystemSchedulerRun>({
      width: 150,
      desktopInlineKeys: ['detail', 'ack'],
      actions: (record) => [
        { key: 'detail', label: '详情', onClick: () => void openRunDetail(record) },
        {
          key: 'ack',
          label: '确认',
          type: 'primary',
          disabled: !record.alertMessage || !!record.alertAckAt || !canAckAlert,
          disabledReason: !record.alertMessage ? '无告警' : record.alertAckAt ? '已确认' : '缺少确认权限',
          onClick: () => void handleAcknowledgeAlert(record),
        },
      ],
    }),
  ];

  const nodeColumns: ColumnProps<SystemSchedulerNode>[] = [
    // nodeId 即 hostname:pid（process-identity.ts），第二行 hostname / pid 与之重复，只保留单行可复制 ID
    copyableNoColumn<SystemSchedulerNode>('节点', 'nodeId', { width: 260, fixed: 'left' }),
    {
      title: '状态',
      dataIndex: 'active',
      width: 120,
      render: (_: unknown, record) => (
        <Tag color={record.active && !record.stale ? 'green' : 'red'}>
          {record.active && !record.stale ? '在线' : '离线'}
        </Tag>
      ),
    },
    // 只含 api 的节点仅声明任务、投递作业；执行由 worker 节点承担
    overflowTagColumn<SystemSchedulerNode>({
      title: '角色',
      dataIndex: 'roles',
      width: 150,
      contentWidth: 118,
      getItems: (roles) =>
        ((roles as SystemSchedulerNode['roles'] | undefined) ?? []).map((role) => ({
          key: role,
          label: PROCESS_ROLE_LABELS[role],
          color: role === 'worker' ? 'blue' : 'grey',
        })),
      popoverWidth: 150,
    }),
    { title: '版本', dataIndex: 'version', minWidth: 140, render: renderEllipsis },
    dateTimeColumn('启动时间', 'startedAt'),
    dateTimeColumn('最近心跳', 'lastHeartbeatAt'),
    { title: '注册任务', dataIndex: 'registeredTaskCount', width: 120, align: 'right' },
    { title: '运行任务', dataIndex: 'runningJobCount', width: 120, align: 'right' },
  ];

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as TabKey)}
        lazyRender
      >
        <TabPane tab="系统任务" itemKey="tasks">
          <ListSearchToolbar
            keyword={
              <KeywordInput
                placeholder="搜索任务名称/标识/说明"
                value={taskSearch.keyword}
                onChange={(value) => setTaskSearch((prev) => ({ ...prev, keyword: value }))}
                width={240}
              />
            }
            filters={
              <>
                <FilterSelect
                  placeholder="全部模块"
                  items={moduleOptions}
                  value={taskSearch.module}
                  onChange={(value) => setTaskSearch((prev) => ({ ...prev, module: value }))}
                  width={140}
                />
                <FilterSelect
                  placeholder="全部类型"
                  items={[
                    { value: 'recurring', label: '周期任务' },
                    { value: 'queue', label: '队列 Worker' },
                  ]}
                  value={taskSearch.taskType}
                  onChange={(value) => setTaskSearch((prev) => ({ ...prev, taskType: value }))}
                  width={140}
                />
                <StatusSelect
                  items={[
                    { value: 'running', label: '运行中' },
                    { value: 'success', label: '成功' },
                    { value: 'failed', label: '失败' },
                  ]}
                  value={taskSearch.status}
                  onChange={(value) => setTaskSearch((prev) => ({ ...prev, status: value }))}
                />
              </>
            }
            onSearch={() => void queryClient.invalidateQueries({ queryKey: systemSchedulerKeys.tasks })}
            onReset={() => {
              setTaskSearch(defaultTaskSearch);
              void queryClient.invalidateQueries({ queryKey: systemSchedulerKeys.tasks });
            }}
            actions={
              <Button
                icon={<RefreshCw size={14} />}
                onClick={() => void tasksQuery.refetch()}
                loading={tasksQuery.isFetching}
              >
                刷新
              </Button>
            }
            filterTitle="系统任务筛选"
          />

          <ConfigurableTable
            bordered
            rowKey="name"
            clientSortKey="tasks"
            columns={taskColumns}
            dataSource={filteredTasks}
            loading={tasksQuery.isFetching}
            pagination={false}
            columnSettingsKey="system-scheduler-tasks"
            onRefresh={() => void tasksQuery.refetch()}
            refreshLoading={tasksQuery.isFetching}
          />
        </TabPane>

        <TabPane tab="运行日志" itemKey="runs">
          <ListSearchToolbar
            filters={
              <>
                <FilterSelect
                  placeholder="全部任务"
                  items={taskOptions}
                  {...runSearch.bind('taskName')}
                  width={220}
                  filter
                />
                <FilterSelect
                  placeholder="全部类型"
                  items={[
                    { value: 'recurring', label: '周期任务' },
                    { value: 'queue', label: '队列 Worker' },
                  ]}
                  {...runSearch.bind('taskType')}
                />
                <FilterSelect
                  placeholder="全部触发方式"
                  items={[
                    { value: 'schedule', label: '自动调度' },
                    { value: 'manual', label: '手动执行' },
                    { value: 'queue', label: '队列触发' },
                  ]}
                  {...runSearch.bind('triggerType')}
                  width={140}
                />
                <StatusSelect
                  items={[
                    { value: 'running', label: '运行中' },
                    { value: 'success', label: '成功' },
                    { value: 'failed', label: '失败' },
                  ]}
                  {...runSearch.bind('status')}
                />
                <FilterSelect
                  placeholder="全部告警状态"
                  items={[
                    { value: 'alerted', label: '有告警' },
                    { value: 'unacked', label: '未确认' },
                  ]}
                  {...runSearch.bind('alertStatus')}
                  width={140}
                />
                <DateRangeFilter {...runSearch.bind('timeRange')} />
              </>
            }
            onSearch={runSearch.handleSearch}
            onReset={runSearch.handleReset}
            actions={
              <>
                <Button
                  icon={<RefreshCw size={14} />}
                  onClick={() => void runsQuery.refetch()}
                  loading={runsQuery.isFetching}
                >
                  刷新
                </Button>
                {canCleanup && (
                  <ClearLogsButtons
                    label="运行日志"
                    loading={cleanupRunsMutation.isPending}
                    onClear={handleCleanupRuns}
                    allowClearAll
                  />
                )}
              </>
            }
            filterTitle="运行日志筛选"
          />

          <ConfigurableTable<SystemSchedulerRun>
            columns={runColumns}
            onChange={(change) => changeRunSort(change, () => runSearch.setPage(1))}
            {...listTableProps(runsQuery, { pagination: buildPagination })}
            columnSettingsKey="system-scheduler-runs"
          />
        </TabPane>

        <TabPane tab="执行节点" itemKey="nodes">
          <SearchToolbar>
            <Button
              type="primary"
              icon={<RefreshCw size={14} />}
              onClick={() => void nodesQuery.refetch()}
              loading={nodesQuery.isFetching}
            >
              刷新
            </Button>
          </SearchToolbar>

          <ConfigurableTable<SystemSchedulerNode>
            clientSortKey="nodes"
            columns={nodeColumns}
            {...listTableProps(nodesQuery, { rowKey: 'nodeId', pagination: buildNodesPagination })}
            columnSettingsKey="system-scheduler-nodes"
          />
        </TabPane>
      </Tabs>

      <AppModal
        {...configModal.modalProps}
        title={configTask ? `调度策略 - ${configTask.title}` : '调度策略'}
        width={760}
        okText="保存"
        cancelText="取消"
      >
        {configTask && (
          <Form key={configModal.formKey} {...configModal.formProps}>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Switch field="enabled" label="启用任务" disabled={configTask.taskType === 'queue'} />
              </Col>
              <Col span={12}>
                <Form.Switch field="alertEnabled" label="启用告警" />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.InputNumber
                  field="logRetentionDays"
                  label="留存天数"
                  min={1}
                  max={3650}
                  style={{ width: '100%' }}
                  rules={[{ required: true, message: '请输入留存天数' }]}
                />
              </Col>
              <Col span={12}>
                <Form.InputNumber
                  field="logRetentionRuns"
                  label="每任务保留条数"
                  min={1}
                  max={100000}
                  style={{ width: '100%' }}
                  rules={[{ required: true, message: '请输入保留条数' }]}
                />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.InputNumber
                  field="timeoutMs"
                  label="超时告警毫秒"
                  min={100}
                  max={86400000}
                  style={{ width: '100%' }}
                  placeholder="为空表示不启用"
                />
              </Col>
              <Col span={12}>
                <Form.InputNumber
                  field="failureAlertThreshold"
                  label="连续失败阈值"
                  min={1}
                  max={100}
                  style={{ width: '100%' }}
                  rules={[{ required: true, message: '请输入失败阈值' }]}
                />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Select
                  field="alertChannels"
                  label="告警渠道"
                  multiple
                  maxTagCount={NOTIFY_CHANNEL_OPTIONS.length}
                  optionList={NOTIFY_CHANNEL_OPTIONS}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col span={12}>
                <Form.Switch field="manualSingleton" label="手动执行防重" disabled={!configTask.allowManualRun} />
              </Col>
            </Row>
            <FormUserSelect field="alertUserIds" label="通知用户" multiple />
            <Form.TextArea
              field="alertEmailsText"
              label="通知邮箱"
              placeholder="多个邮箱可用换行或逗号分隔"
              autosize={{ minRows: 2, maxRows: 4 }}
            />
            <Form.Input field="alertWebhookUrl" label="Webhook URL" placeholder="https://example.com/webhook" />
          </Form>
        )}
      </AppModal>

      <AppModal
        visible={!!detailRun}
        title={detailRun ? `运行日志 #${detailRun.id}` : '运行日志详情'}
        width={700}
        style={{ top: 40 }}
        onCancel={() => setDetailRun(null)}
        footer={
          detailRun?.alertMessage && !detailRun.alertAckAt ? (
            <ModalFooter
              onCancel={() => setDetailRun(null)}
              onOk={() => handleAcknowledgeAlert()}
              cancelText="关闭"
              okText="确认告警"
              loading={ackAlertMutation.isPending}
              disabled={!canAckAlert}
            />
          ) : null
        }
      >
        {detailRun && (
          <div>
            <Descriptions
              align="left"
              layout="horizontal"
              column={2}
              data={[
                { key: '模块', value: detailRun.module },
                {
                  key: '状态',
                  value: (
                    <Tag color={runStatusMap[detailRun.status].color} size="small">
                      {runStatusMap[detailRun.status].label}
                    </Tag>
                  ),
                },
                {
                  key: '任务',
                  span: 2,
                  value: (
                    <Space spacing={6} wrap>
                      <span>{detailRun.taskTitle}</span>
                      <Typography.Text code size="small">
                        {detailRun.taskName}
                      </Typography.Text>
                    </Space>
                  ),
                },
                {
                  key: '类型',
                  value: (
                    <Tag color={taskTypeMap[detailRun.taskType].color} size="small">
                      {taskTypeMap[detailRun.taskType].label}
                    </Tag>
                  ),
                },
                {
                  key: '触发',
                  value: (
                    <Tag color={triggerTypeMap[detailRun.triggerType].color} size="small">
                      {triggerTypeMap[detailRun.triggerType].label}
                    </Tag>
                  ),
                },
                { key: '耗时', value: formatDuration(detailRun.durationMs) },
                { key: '执行节点', value: renderNode(detailRun.nodeHostname, detailRun.nodePid) },
                { key: '开始时间', value: formatDateTime(detailRun.startedAt) },
                { key: '结束时间', value: detailRun.endedAt ? formatDateTime(detailRun.endedAt) : EMPTY_PLACEHOLDER },
                {
                  key: '确认状态',
                  value: detailRun.alertMessage ? (
                    <Tag color={detailRun.alertAckAt ? 'green' : 'red'} size="small">
                      {detailRun.alertAckAt
                        ? `已确认：${detailRun.alertAckByName ?? detailRun.alertAckBy ?? EMPTY_PLACEHOLDER}`
                        : '未确认'}
                    </Tag>
                  ) : (
                    '无告警'
                  ),
                },
                {
                  key: '告警时间',
                  value: detailRun.alertedAt ? formatDateTime(detailRun.alertedAt) : EMPTY_PLACEHOLDER,
                },
                {
                  key: 'Job ID',
                  span: 2,
                  value: detailRun.jobId ? (
                    <Typography.Text copyable={{ content: detailRun.jobId }} size="small">
                      {detailRun.jobId}
                    </Typography.Text>
                  ) : (
                    EMPTY_PLACEHOLDER
                  ),
                },
              ]}
            />
            {detailRun.alertMessage && (
              <div style={{ padding: '10px 0', borderTop: '1px solid var(--semi-color-border)' }}>
                <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12, marginBottom: 4 }}>告警信息</div>
                <Typography.Paragraph
                  copyable={{ content: detailRun.alertMessage }}
                  style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 13 }}
                >
                  {detailRun.alertMessage}
                </Typography.Paragraph>
              </div>
            )}
            {(detailRun.errorMessage || detailRun.resultMessage) && (
              <div style={{ padding: '10px 0', borderTop: '1px solid var(--semi-color-border)' }}>
                <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12, marginBottom: 4 }}>
                  {detailRun.errorMessage ? '错误信息' : '执行输出'}
                </div>
                <Typography.Paragraph
                  copyable={{ content: detailRun.errorMessage ?? detailRun.resultMessage ?? '' }}
                  style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 13, maxHeight: 240, overflowY: 'auto' }}
                >
                  {detailRun.errorMessage ?? detailRun.resultMessage}
                </Typography.Paragraph>
              </div>
            )}
            {detailQuery.isFetching && (
              <div style={{ paddingTop: 4 }}>
                <Typography.Text type="tertiary" size="small">
                  正在刷新详情...
                </Typography.Text>
              </div>
            )}
          </div>
        )}
      </AppModal>
    </div>
  );
}
