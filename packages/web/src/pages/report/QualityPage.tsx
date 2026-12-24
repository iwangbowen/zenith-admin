import { useState } from 'react';
import {
  Banner,
  Col,
  Empty,
  Form,
  Modal,
  Row,
  SideSheet,
  Space,
  TabPane,
  Tabs,
  Tag,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type {
  ReportDqAnomaly,
  ReportDqAnomalyStatus,
  ReportDqRule,
  ReportDqRuleType,
  ReportDqRun,
  ReportDqRunStatus,
  ReportDqScore,
} from '@zenith/shared/report';
import { MetricMeter } from '@/components/data-viz/MetricMeter';
import ConfigurableTable from '@/components/ConfigurableTable';
import { CronBuilderPopover } from '@/components/CronBuilderPopover';
import ExportButton from '@/components/ExportButton';
import { FormTimezoneSelect } from '@/components/FormTimezoneSelect';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  reportDqKeys,
  useCurrentReportDqScore,
  useDeleteReportDqRule,
  useReportDqAnomalyList,
  useReportDqRuleList,
  useReportDqRunList,
  useReportDqScoreHistory,
  useRunReportDqRule,
  useSaveReportDqRule,
  useToggleReportDqRule,
  useUpdateReportDqAnomalyStatus,
} from '@/hooks/queries/report-dq';
import { useEnabledReportDatasets } from '@/hooks/queries/report-datasets';
import {
  dateTimeColumn,
  EMPTY_PLACEHOLDER,
  overflowTagColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { DEFAULT_TIMEZONE } from '@/utils/timezones';
import {
  REPORT_DQ_ANOMALY_STATUS_LABELS,
  REPORT_DQ_ANOMALY_STATUS_OPTIONS,
  REPORT_DQ_TRIGGER_LABELS,
} from '@zenith/shared/report';
import {
  dqRunStatusLabel,
  dqTaskSubmissionMessage,
  formatDqPassRate,
  normalizeDqRuleFormValues,
} from './report-platform-utils';
import { CreateButton } from '@/components/toolbar-controls';
import { ListSearchToolbar, listTableProps, useStatusToggle, useCrudOperationColumn } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { FilterSelect } from '@/components/search-filters';
import { useListPage } from '@/hooks/useListPage';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { enumValueOf } from '@zenith/shared/core';
import { REPORT_DQ_RUN_STATUSES } from '@zenith/shared/report';
import { EditFormModal } from '@/components/EditFormModal';
import { JsonBlock } from '@/components/JsonBlock';
const ruleTypeOptions: { value: ReportDqRuleType; label: string }[] = [
  { value: 'not_null', label: '非空' },
  { value: 'uniqueness', label: '唯一性' },
  { value: 'range', label: '范围' },
  { value: 'pattern', label: '正则模式' },
  { value: 'freshness', label: '新鲜度' },
  { value: 'row_count', label: '行数' },
  { value: 'custom_sql', label: '自定义 SQL' },
];
const severityOptions = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'critical', label: '严重' },
];
const severityColor = { low: 'grey', medium: 'blue', high: 'orange', critical: 'red' } as const;
const runStatusColor: Record<ReportDqRunStatus, 'grey' | 'blue' | 'green' | 'red' | 'amber'> = {
  pending: 'grey',
  running: 'blue',
  succeeded: 'green',
  failed: 'red',
  cancelled: 'amber',
};

function RuleConfigFields({ type }: Readonly<{ type: ReportDqRuleType }>) {
  if (type === 'range')
    return (
      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Form.InputNumber field="min" label="最小值" style={{ width: '100%' }} />
        </Col>
        <Col xs={24} md={12}>
          <Form.InputNumber field="max" label="最大值" style={{ width: '100%' }} />
        </Col>
      </Row>
    );
  if (type === 'pattern')
    return <Form.Input field="pattern" label="正则表达式" rules={[{ required: true, message: '请输入正则表达式' }]} />;
  if (type === 'freshness')
    return (
      <Form.InputNumber
        field="maxAgeMinutes"
        label="最大延迟"
        suffix="分钟"
        min={1}
        style={{ width: '100%' }}
        rules={[{ required: true }]}
      />
    );
  if (type === 'row_count')
    return (
      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Form.InputNumber field="minRows" label="最少行数" min={0} style={{ width: '100%' }} />
        </Col>
        <Col xs={24} md={12}>
          <Form.InputNumber field="maxRows" label="最多行数" min={0} style={{ width: '100%' }} />
        </Col>
      </Row>
    );
  if (type === 'custom_sql')
    return (
      <Form.TextArea
        field="sql"
        label="校验 SQL"
        autosize
        rows={5}
        rules={[{ required: true, message: '请输入安全只读 SQL' }]}
      />
    );
  return null;
}

interface DqSearch {
  datasetId?: number;
  ruleType?: ReportDqRuleType;
  /** 下拉以字符串承载，查询时再转布尔 */
  enabled?: 'true' | 'false';
  anomalyStatus?: ReportDqAnomalyStatus;
  runStatus?: ReportDqRunStatus;
}

const ENABLED_OPTIONS = [
  { value: 'true', label: '启用' },
  { value: 'false', label: '停用' },
] as const;
const QUALITY_LIST_PAGES = ['run', 'anomaly', 'score'] as const;

export default function QualityPage() {
  const { hasPermission } = usePermission();
  const [activeTab, setActiveTab] = useUrlTabState(['rules', 'scores', 'anomalies', 'runs'] as const, 'rules');
  const { sort, sortColumn, changeSort } = useServerTableSort(['lastRunAt', 'severity'] as const, { urlKey: 'list' });
  const {
    sort: runSort,
    sortColumn: runSortColumn,
    changeSort: changeRunSort,
  } = useServerTableSort(['startedAt', 'passRate', 'durationMs'] as const, { urlKey: 'run' });
  const {
    sort: anomalySort,
    sortColumn: anomalySortColumn,
    changeSort: changeAnomalySort,
  } = useServerTableSort(['createdAt', 'severity'] as const, { urlKey: 'anomaly' });
  const {
    sort: scoreSort,
    sortColumn: scoreSortColumn,
    changeSort: changeScoreSort,
  } = useServerTableSort(['measuredAt', 'score', 'totalRules', 'passedRules', 'failedRules'] as const, {
    urlKey: 'score',
    defaultSort: { sortBy: 'measuredAt', sortOrder: 'desc' },
  });
  // 四个页签共用已提交的筛选，各自保存分页和排序。
  const defaultSearchParams: DqSearch = {
    datasetId: undefined,
    ruleType: undefined,
    enabled: undefined,
    anomalyStatus: undefined,
    runStatus: undefined,
  };
  const {
    draftParams,
    setField,
    bind,
    submittedParams: submitted,
    handleSearch: applySearch,
    handleReset: resetSearch,
    applySearch: applyParams,
    tableProps,
    listQuery: rulesQuery,
  } = useListPage({
    urlKey: 'list',
    resetPageKeys: QUALITY_LIST_PAGES,
    defaults: defaultSearchParams,
    listKey: reportDqKeys.lists,
    extraKeys: [reportDqKeys.runLists, reportDqKeys.anomalyLists, reportDqKeys.scoreLists, reportDqKeys.currentScores],
    extraQuery: sort,
    useList: useReportDqRuleList,
    toQuery: (s) => ({
      datasetId: s.datasetId,
      type: s.ruleType,
      enabled: s.enabled === undefined ? undefined : s.enabled === 'true',
    }),
    table: { empty: <Empty title="暂无质量规则" /> },
  });
  useListDeepLink(
    ['status'],
    ({ status }) => {
      const runStatus = enumValueOf(REPORT_DQ_RUN_STATUSES, status);
      if (runStatus) applyParams({ ...submitted, runStatus });
    },
    { getNextParams: ({ status }) => (enumValueOf(REPORT_DQ_RUN_STATUSES, status) ? { tab: 'runs' } : undefined) },
  );
  const [formRuleType, setFormRuleType] = useState<ReportDqRuleType>('not_null');
  const [cronExprValue, setCronExprValue] = useState('');
  const [historyRule, setHistoryRule] = useState<ReportDqRule | null>(null);
  const [sampleAnomaly, setSampleAnomaly] = useState<ReportDqAnomaly | null>(null);

  const datasetsQuery = useEnabledReportDatasets();
  const datasetOptions = (datasetsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }));
  const runPagination = usePagination({ urlKey: 'run' });
  const anomalyPagination = usePagination({ urlKey: 'anomaly' });
  const scorePagination = usePagination({ urlKey: 'score' });
  const runFilterQuery = useFilterQuery({
    datasetId: submitted.datasetId,
    status: submitted.runStatus,
  });
  const anomalyFilterQuery = useFilterQuery({
    datasetId: submitted.datasetId,
    status: submitted.anomalyStatus,
  });
  const runsQuery = useReportDqRunList({
    page: runPagination.page,
    pageSize: runPagination.pageSize,
    ...runFilterQuery,
    ...runSort,
  });
  const historyQuery = useReportDqRunList({ page: 1, pageSize: 30, ruleId: historyRule?.id }, !!historyRule);
  const anomaliesQuery = useReportDqAnomalyList({
    page: anomalyPagination.page,
    pageSize: anomalyPagination.pageSize,
    ...anomalyFilterQuery,
    ...anomalySort,
  });
  const currentScoreQuery = useCurrentReportDqScore(submitted.datasetId, activeTab === 'scores');
  const scoresQuery = useReportDqScoreHistory(
    submitted.datasetId,
    { page: scorePagination.page, pageSize: scorePagination.pageSize, ...scoreSort },
    activeTab === 'scores',
  );
  const saveMutation = useSaveReportDqRule();
  const deleteMutation = useDeleteReportDqRule();
  const toggleMutation = useToggleReportDqRule();
  const runMutation = useRunReportDqRule();
  const anomalyMutation = useUpdateReportDqAnomalyStatus();
  const ruleStatus = useStatusToggle<ReportDqRule>({
    isEnabled: (record) => record.enabled,
    toggle: (record) => toggleMutation.mutateAsync({ params: { id: record.id } }),
    disabled: !hasPermission('report:dq:update'),
    messages: { enabled: null, disabled: null },
  });

  const ruleModal = useEditModal<ReportDqRule, Record<string, unknown>>({
    entityName: '质量规则',
    save: saveMutation,
    defaults: { type: 'not_null', severity: 'medium', timezone: DEFAULT_TIMEZONE, enabled: true },
    labelWidth: 110,
    toValues: (record) => ({
      ...record,
      ...record.config,
    }),
    beforeSave: (values, { isEdit }) => normalizeDqRuleFormValues(values, isEdit),
    successMessage: ({ isEdit }) => (isEdit ? '质量规则已更新' : '质量规则已创建'),
  });
  const openCreate = () => {
    setFormRuleType('not_null');
    setCronExprValue('');
    ruleModal.openCreate();
  };
  const openEdit = (record: ReportDqRule) => {
    setFormRuleType(record.type);
    setCronExprValue(record.cron ?? '');
    ruleModal.openEdit(record);
  };
  const runRule = async (record: ReportDqRule) => {
    try {
      const task = await runMutation.mutateAsync({ params: { id: record.id }, body: { sampleLimit: 20 } });
      Toast.success(dqTaskSubmissionMessage(task));
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : '质量任务提交失败');
    }
  };
  const updateAnomaly = (record: ReportDqAnomaly, status: 'acknowledged' | 'resolved' | 'ignored') => {
    Modal.confirm({
      title:
        status === 'acknowledged'
          ? '确认已知悉该异常？'
          : status === 'resolved'
            ? '确认该异常已解决？'
            : '忽略该质量异常？',
      content: record.title,
      onOk: async () => {
        await anomalyMutation.mutateAsync({ params: { id: record.id }, body: { status } });
        Toast.success(status === 'acknowledged' ? '异常已确认' : status === 'resolved' ? '异常已解决' : '异常已忽略');
      },
    });
  };

  const operationColumn = useCrudOperationColumn<ReportDqRule>({
    permission: 'report:dq',
    edit: openEdit,
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    title: (record) => `删除规则「${record.name}」？`,
    successMessage: '规则已删除',
    extra: (record) => [
      {
        key: 'run',
        label: '执行',
        hidden: !hasPermission('report:dq:run'),
        loading: runMutation.isPending && runMutation.variables?.params.id === record.id,
        onClick: () => void runRule(record),
      },
    ],
    extraBetween: (record) => [{ key: 'history', label: '运行历史', onClick: () => setHistoryRule(record) }],
    width: 180,
    desktopInlineKeys: ['run', 'edit'],
  });

  const ruleColumns: ColumnProps<ReportDqRule>[] = [
    { title: '规则名称', dataIndex: 'name', minWidth: 180, render: renderEllipsis },
    { title: '数据集', dataIndex: 'datasetName', width: 160, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'type',
      width: 120,
      render: (v) => ruleTypeOptions.find((item) => item.value === v)?.label ?? v,
    },
    { title: '字段', dataIndex: 'field', width: 120, render: renderEllipsis },
    {
      title: '严重度',
      dataIndex: 'severity',
      width: 90,
      ...sortColumn('severity'),
      render: (v: ReportDqRule['severity']) => (
        <Tag color={severityColor[v]}>{severityOptions.find((i) => i.value === v)?.label}</Tag>
      ),
    },
    { title: 'Cron', dataIndex: 'cron', width: 160, render: (v) => renderEllipsis(v || '仅手动') },
    { title: '时区', dataIndex: 'timezone', width: 150, render: renderEllipsis },
    { ...dateTimeColumn('最近运行', 'lastRunAt'), ...sortColumn('lastRunAt') },
    ruleStatus.column({ dataIndex: 'enabled' }),
    operationColumn,
  ];
  const runColumns: ColumnProps<ReportDqRun>[] = [
    {
      title: '规则',
      dataIndex: 'ruleId',
      minWidth: 150,
      render: (v: number, r) => renderEllipsis(r.ruleName || `#${v}`),
    },
    {
      title: '数据集',
      dataIndex: 'datasetId',
      width: 150,
      render: (v: number, r) => renderEllipsis(r.datasetName || `#${v}`),
    },
    {
      title: '触发方式',
      dataIndex: 'triggerType',
      width: 110,
      render: (v: ReportDqRun['triggerType']) => REPORT_DQ_TRIGGER_LABELS[v] ?? v,
    },
    { title: '检查/失败行', width: 140, render: (_v, r) => `${r.checkedRows} / ${r.failedRows}` },
    {
      title: '通过率',
      dataIndex: 'passRate',
      width: 110,
      align: 'right',
      ...runSortColumn('passRate'),
      render: (v) => formatDqPassRate(v),
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 100,
      align: 'right',
      ...runSortColumn('durationMs'),
      render: (v) => (v == null ? EMPTY_PLACEHOLDER : `${v}ms`),
    },
    { ...dateTimeColumn('开始时间', 'startedAt'), ...runSortColumn('startedAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      fixed: 'right',
      render: (v: ReportDqRunStatus) => <Tag color={runStatusColor[v]}>{dqRunStatusLabel(v)}</Tag>,
    },
  ];
  const anomalyColumns: ColumnProps<ReportDqAnomaly>[] = [
    { title: '异常', dataIndex: 'title', minWidth: 230, render: renderEllipsis },
    {
      title: '数据集',
      dataIndex: 'datasetId',
      width: 150,
      render: (v: number, r) => renderEllipsis(r.datasetName || `#${v}`),
    },
    {
      title: '规则',
      dataIndex: 'ruleId',
      width: 150,
      render: (v: number | null, r) => renderEllipsis(v ? r.ruleName || `#${v}` : null),
    },
    {
      title: '严重度',
      dataIndex: 'severity',
      width: 90,
      ...anomalySortColumn('severity'),
      render: (v: ReportDqAnomaly['severity']) => (
        <Tag color={severityColor[v]}>{severityOptions.find((item) => item.value === v)?.label ?? v}</Tag>
      ),
    },
    { title: '详情', dataIndex: 'detail', width: 260, render: renderEllipsis },
    { ...dateTimeColumn('发现时间', 'createdAt'), ...anomalySortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (v: ReportDqAnomalyStatus) => <Tag>{REPORT_DQ_ANOMALY_STATUS_LABELS[v] ?? v}</Tag>,
    },
    createOperationColumn<ReportDqAnomaly>({
      width: 220,
      actions: (record) => [
        {
          key: 'sample',
          label: '失败样本',
          hidden: !record.sample || Object.keys(record.sample).length === 0,
          onClick: () => setSampleAnomaly(record),
        },
        {
          key: 'ack',
          label: '确认',
          hidden: !hasPermission('report:dq:update') || record.status !== 'open',
          onClick: () => updateAnomaly(record, 'acknowledged'),
        },
        {
          key: 'resolve',
          label: '解决',
          hidden: !hasPermission('report:dq:update') || !['open', 'acknowledged'].includes(record.status),
          onClick: () => updateAnomaly(record, 'resolved'),
        },
        {
          key: 'ignore',
          label: '忽略',
          hidden: !hasPermission('report:dq:update') || !['open', 'acknowledged'].includes(record.status),
          onClick: () => updateAnomaly(record, 'ignored'),
        },
      ],
    }),
  ];
  const scoreColumns: ColumnProps<ReportDqScore>[] = [
    {
      title: '评分',
      dataIndex: 'score',
      width: 160,
      ...scoreSortColumn('score'),
      render: (v) => {
        const score = Number(v);
        const displayScore = Number.isFinite(score) ? score.toFixed(2) : EMPTY_PLACEHOLDER;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ minWidth: 42 }}>{displayScore}</span>
            <MetricMeter
              value={score}
              label="数据质量评分"
              valueText={`${displayScore} 分`}
              tone={score >= 80 ? 'success' : score >= 60 ? 'warning' : 'danger'}
              style={{ flex: 1 }}
            />
          </div>
        );
      },
    },
    { title: '规则总数', dataIndex: 'totalRules', width: 100, align: 'right', ...scoreSortColumn('totalRules') },
    { title: '通过', dataIndex: 'passedRules', width: 90, ...scoreSortColumn('passedRules') },
    { title: '失败', dataIndex: 'failedRules', width: 90, ...scoreSortColumn('failedRules') },
    overflowTagColumn<ReportDqScore>({
      title: '维度明细',
      dataIndex: 'dimensions',
      width: 260,
      contentWidth: 228,
      getItems: (v) => {
        const counts = (v as Record<string, number> | null) ?? {};
        return severityOptions
          .filter((item) => counts[item.value] !== undefined)
          .map((item) => ({
            key: item.value,
            label: `${item.label} ${counts[item.value]}`,
            color: severityColor[item.value as keyof typeof severityColor],
          }));
      },
      tagSize: 'small',
      popoverWidth: 260,
    }),
    { ...dateTimeColumn('测量时间', 'measuredAt'), ...scoreSortColumn('measuredAt') },
  ];

  const datasetFilter = (
    <FilterSelect
      placeholder="全部数据集"
      items={datasetOptions}
      value={draftParams.datasetId}
      onChange={(next) => {
        setField('datasetId')(next);
        // 评分 Tab 选中数据集即自动查询，无需再点「查询」
        if (activeTab === 'scores') applyParams({ ...submitted, datasetId: next });
      }}
      width={190}
      filter
    />
  );
  const commonToolbar = (extraFilters?: React.ReactNode, actions?: React.ReactNode, create?: React.ReactNode) => (
    <ListSearchToolbar
      filters={
        <>
          {datasetFilter}
          {extraFilters}
        </>
      }
      onSearch={applySearch}
      onReset={resetSearch}
      create={create}
      actions={actions}
    />
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as typeof activeTab)}
      >
        <TabPane tab="质量规则" itemKey="rules">
          {commonToolbar(
            <>
              <FilterSelect placeholder="全部规则类型" items={ruleTypeOptions} {...bind('ruleType')} width={140} />
              <FilterSelect placeholder="全部启用状态" items={ENABLED_OPTIONS} {...bind('enabled')} width={140} />
            </>,
            undefined,
            <CreateButton permission="report:dq:create" onClick={openCreate} />,
          )}
          {rulesQuery.isError && (
            <Banner
              type="danger"
              description={rulesQuery.error instanceof Error ? rulesQuery.error.message : '质量规则加载失败'}
            />
          )}
          <ConfigurableTable<ReportDqRule> columns={ruleColumns} onChange={changeSort} {...tableProps} />
        </TabPane>
        <TabPane tab="数据集评分" itemKey="scores">
          {commonToolbar()}
          {!submitted.datasetId && <Banner type="info" description="请选择数据集后查看质量评分与趋势。" />}
          {currentScoreQuery.isError && <Banner type="danger" description="当前评分加载失败" />}
          {currentScoreQuery.data && (
            <Space spacing={24} style={{ margin: '8px 0 16px' }}>
              <Typography.Title heading={3}>{currentScoreQuery.data.score.toFixed(1)}</Typography.Title>
              <Typography.Text>
                通过 {currentScoreQuery.data.passedRules} / {currentScoreQuery.data.totalRules} 条规则
              </Typography.Text>
              <Typography.Text type={currentScoreQuery.data.failedRules ? 'danger' : 'success'}>
                失败 {currentScoreQuery.data.failedRules}
              </Typography.Text>
            </Space>
          )}
          <ConfigurableTable<ReportDqScore>
            columns={scoreColumns}
            onChange={changeScoreSort}
            {...listTableProps(scoresQuery, {
              pagination: scorePagination.buildPagination,
              empty: <Empty title="暂无评分历史" />,
            })}
          />
        </TabPane>
        <TabPane tab="质量异常" itemKey="anomalies">
          {commonToolbar(
            <FilterSelect
              placeholder="全部异常状态"
              items={REPORT_DQ_ANOMALY_STATUS_OPTIONS}
              {...bind('anomalyStatus')}
              width={150}
            />,
          )}
          {anomaliesQuery.isError && <Banner type="danger" description="质量异常加载失败" />}
          <ConfigurableTable<ReportDqAnomaly>
            columns={anomalyColumns}
            onChange={changeAnomalySort}
            {...listTableProps(anomaliesQuery, {
              pagination: anomalyPagination.buildPagination,
              empty: <Empty title="暂无质量异常" />,
            })}
          />
        </TabPane>
        <TabPane tab="运行历史" itemKey="runs">
          {commonToolbar(
            <FilterSelect
              placeholder="全部运行状态"
              items={(['pending', 'running', 'succeeded', 'failed', 'cancelled'] as ReportDqRunStatus[]).map((v) => ({
                value: v,
                label: dqRunStatusLabel(v),
              }))}
              {...bind('runStatus')}
              width={140}
            />,
            <ExportButton entity="report.dq-runs" query={runFilterQuery} />,
          )}
          {runsQuery.isError && <Banner type="danger" description="运行历史加载失败" />}
          <ConfigurableTable<ReportDqRun>
            columns={runColumns}
            onChange={changeRunSort}
            {...listTableProps(runsQuery, {
              pagination: runPagination.buildPagination,
              empty: <Empty title="暂无运行记录" />,
            })}
          />
        </TabPane>
      </Tabs>

      <EditFormModal
        modal={ruleModal}
        width={680}
        formProps={{
          onValueChange: (values: Record<string, unknown>) => {
            if (values.type) setFormRuleType(values.type as ReportDqRuleType);
            if (typeof values.cron === 'string') setCronExprValue(values.cron);
          },
        }}
      >
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Input field="name" label="规则名称" rules={[{ required: true, message: '请输入规则名称' }]} />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="datasetId"
              label="数据集"
              filter
              style={{ width: '100%' }}
              optionList={datasetOptions}
              rules={[{ required: true, message: '请选择数据集' }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="type"
              label="规则类型"
              style={{ width: '100%' }}
              optionList={ruleTypeOptions}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="severity"
              label="严重度"
              style={{ width: '100%' }}
              optionList={severityOptions}
              rules={[{ required: true }]}
            />
          </Col>
          {!['row_count', 'custom_sql'].includes(formRuleType) && (
            <Col xs={24} md={12}>
              <Form.Input field="field" label="校验字段" rules={[{ required: true, message: '请输入校验字段' }]} />
            </Col>
          )}
          <Col xs={24} md={12}>
            <Form.Switch field="enabled" label="启用规则" />
          </Col>
          <Col xs={24} md={12}>
            <Form.Input
              field="cron"
              label="Cron 表达式"
              placeholder="留空仅手动执行"
              showClear
              addonAfter={
                <CronBuilderPopover
                  value={cronExprValue}
                  onApply={(expression) => {
                    ruleModal.formApi.current?.setValue('cron', expression);
                    setCronExprValue(expression);
                  }}
                />
              }
            />
          </Col>
          <Col xs={24} md={12}>
            <FormTimezoneSelect />
          </Col>
        </Row>
        <RuleConfigFields type={formRuleType} />
      </EditFormModal>

      <SideSheet
        title={`运行历史：${historyRule?.name ?? ''}`}
        visible={!!historyRule}
        width={980}
        onCancel={() => setHistoryRule(null)}
      >
        {historyQuery.isError && <Banner type="danger" description="规则运行历史加载失败" />}
        <ConfigurableTable
          columns={runColumns}
          {...listTableProps(historyQuery, { empty: <Empty title="暂无运行记录" /> })}
        />
      </SideSheet>

      <SideSheet
        title={`失败样本：${sampleAnomaly?.title ?? ''}`}
        visible={!!sampleAnomaly}
        width={720}
        onCancel={() => setSampleAnomaly(null)}
      >
        {sampleAnomaly && (
          <Space vertical align="start" style={{ width: '100%' }}>
            {sampleAnomaly.detail && <Typography.Text>{sampleAnomaly.detail}</Typography.Text>}
            <JsonBlock value={sampleAnomaly.sample} maxHeight={560} style={{ width: '100%' }} />
          </Space>
        )}
      </SideSheet>
    </div>
  );
}
