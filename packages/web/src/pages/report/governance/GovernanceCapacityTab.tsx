import { useState } from 'react';
import { Banner, Col, Empty, Form, Row, SideSheet, Space, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type {
  ReportQueryCostLog,
  ReportQueryCostTrendPoint,
  ReportQueryQuota,
  ReportQuotaScope,
} from '@zenith/shared/report';
import ConfigurableTable from '@/components/ConfigurableTable';
import { confirmAndDelete, ListSearchToolbar, listTableProps } from '@/components/list-page';
import ExportButton from '@/components/ExportButton';
import { FormTimezoneSelect } from '@/components/FormTimezoneSelect';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import { useListSearch } from '@/hooks/useListSearch';
import { usePagination } from '@/hooks/usePagination';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  reportQueryCapacityKeys,
  useDeleteReportQueryQuota,
  useReportQueryCostLogs,
  useReportQueryCostStats,
  useReportQueryCostTrend,
  useReportQueryQuotaList,
  useReportQueryQuotaUsage,
  useResetReportQueryQuota,
  useSaveReportQueryQuota,
} from '@/hooks/queries/report-query-capacity';
import { toUserOptions, useAllUsers } from '@/hooks/queries/users';
import { formatDateTimeRangeValuesForApi } from '@/utils/date';
import { validateQuotaForm } from '../report-platform-utils';
import { CreateButton } from '@/components/toolbar-controls';
import { DateRangeFilter, NumberFilter } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { dateColumn, dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { DEFAULT_TIMEZONE } from '@/utils/timezones';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';

interface CostSearchParams {
  datasetId?: number;
  datasourceId?: number;
  timeRange: [Date, Date] | null;
}

const defaultCostSearch: CostSearchParams = { datasetId: undefined, datasourceId: undefined, timeRange: null };

const costNumberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const countNumberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

function formatCostUnits(value: number): string {
  return Number.isFinite(value) ? costNumberFormatter.format(value) : EMPTY_PLACEHOLDER;
}

function formatCount(value: number): string {
  return Number.isFinite(value) ? countNumberFormatter.format(value) : EMPTY_PLACEHOLDER;
}

/** 配额上限为 0 表示不限（服务端以 > 0 判定是否生效）。 */
function formatLimit(value: number): string {
  return value > 0 ? countNumberFormatter.format(value) : '不限';
}

/** 展示「已用 / 上限」，上限为 0 时只显示已用，避免出现「23 / 0」这类误导。 */
function formatUsage(used: number, limit: number, unit = ''): string {
  if (limit > 0) return `${formatCount(used)} / ${formatCount(limit)}${unit}`;
  return `${formatCount(used)}${unit}（不限）`;
}

export default function GovernanceCapacityTab() {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination } = usePagination({ urlKey: 'governanceCapacity' });
  const [quotaScope, setQuotaScope] = useState<ReportQuotaScope>('tenant');
  const [usageQuota, setUsageQuota] = useState<ReportQueryQuota | null>(null);
  // 成本筛选条驱动日志 / 统计 / 趋势三个查询：「查询」时一并回源
  const costs = useListSearch<CostSearchParams>({
    urlKey: 'governanceCapacityCosts',
    defaults: defaultCostSearch,
    listKey: reportQueryCapacityKeys.costLogsLists,
    extraKeys: [reportQueryCapacityKeys.costStatsAll, reportQueryCapacityKeys.costTrendAll],
  });

  const quotasQuery = useReportQueryQuotaList({ page, pageSize });
  const usageQuery = useReportQueryQuotaUsage(usageQuota?.id, undefined, !!usageQuota);
  // 已提交筛选 → 契约查询参数：只映射一次，日志 / 统计 / 趋势 / 导出共用（契约端点键名为 start / end，取元组形态）
  const submitted = costs.submittedParams;
  const [start, end] = formatDateTimeRangeValuesForApi(submitted.timeRange);
  const costParams = useFilterQuery({
    datasetId: submitted.datasetId,
    datasourceId: submitted.datasourceId,
    start,
    end,
  });
  const costsQuery = useReportQueryCostLogs({ ...costParams, page: costs.page, pageSize: costs.pageSize });
  const statsQuery = useReportQueryCostStats(costParams);
  const trendQuery = useReportQueryCostTrend({ ...costParams, bucket: 'day' });
  const usersQuery = useAllUsers({ enabled: hasPermission('system:user:list') });
  const saveMutation = useSaveReportQueryQuota();
  const deleteMutation = useDeleteReportQueryQuota();
  const resetMutation = useResetReportQueryQuota();

  const quotaModal = useEditModal<ReportQueryQuota, Record<string, unknown>>({
    entityName: '查询配额',
    save: saveMutation,
    defaults: {
      scope: 'tenant',
      maxConcurrent: 5,
      dailyQueryLimit: 1000,
      dailyRowLimit: 1000000,
      dailyByteLimit: 1073741824,
      dailyCostLimit: 10000,
      resetTimezone: DEFAULT_TIMEZONE,
      enabled: true,
    },
    labelWidth: 105,
    beforeSave: (raw, { isEdit }) => {
      const values = {
        ...raw,
        userId: raw.scope === 'tenant' ? null : Number(raw.userId),
        maxConcurrent: Number(raw.maxConcurrent),
        dailyQueryLimit: Number(raw.dailyQueryLimit),
        dailyRowLimit: Number(raw.dailyRowLimit),
        dailyByteLimit: Number(raw.dailyByteLimit),
        dailyCostLimit: Number(raw.dailyCostLimit),
      };
      return validateQuotaForm(values, isEdit);
    },
    successMessage: ({ isEdit }) => (isEdit ? '配额已更新' : '配额已创建'),
  });
  const openQuota = (record?: ReportQueryQuota) => {
    setQuotaScope(record?.scope ?? 'tenant');
    if (record) quotaModal.openEdit(record);
    else quotaModal.openCreate();
  };
  const quotaColumns: ColumnProps<ReportQueryQuota>[] = [
    {
      title: '范围',
      dataIndex: 'scope',
      width: 100,
      render: (v, r) => (v === 'tenant' ? '当前租户' : `用户 #${r.userId}`),
    },
    {
      title: '并发上限',
      dataIndex: 'maxConcurrent',
      width: 110,
      align: 'right',
      render: (v: number) => formatLimit(v),
    },
    {
      title: '日查询',
      dataIndex: 'dailyQueryLimit',
      width: 110,
      align: 'right',
      render: (v: number) => formatLimit(v),
    },
    { title: '日行数', dataIndex: 'dailyRowLimit', width: 130, align: 'right', render: (v: number) => formatLimit(v) },
    { title: '日字节', dataIndex: 'dailyByteLimit', width: 140, align: 'right', render: (v: number) => formatLimit(v) },
    {
      title: '日成本',
      dataIndex: 'dailyCostLimit',
      width: 130,
      align: 'right',
      render: (v: number) => (v > 0 ? formatCostUnits(v) : '不限'),
    },
    { title: '重置时区', dataIndex: 'resetTimezone', minWidth: 150, render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      fixed: 'right',
      render: (v) => <Tag color={v ? 'green' : 'grey'}>{v ? '启用' : '停用'}</Tag>,
    },
    createOperationColumn<ReportQueryQuota>({
      width: 210,
      desktopInlineKeys: ['usage', 'edit'],
      actions: (record) => [
        { key: 'usage', label: '当前用量', onClick: () => setUsageQuota(record) },
        {
          key: 'edit',
          label: '编辑',
          hidden: !hasPermission('report:query-quota:update'),
          onClick: () => openQuota(record),
        },
        {
          key: 'reset',
          label: '重置用量',
          danger: true,
          hidden: !hasPermission('report:query-quota:update'),
          onClick: () => {
            confirmDanger({
              title: '重置当前日期的配额用量？',
              content: '该操作仅重置计量，不会取消正在运行的查询。',
              onOk: async () => {
                await resetMutation.mutateAsync({ params: { id: record.id }, body: {} });
                Toast.success('配额用量已重置');
              },
            });
          },
        },
        {
          key: 'delete',
          label: '删除',
          danger: true,
          hidden: !hasPermission('report:query-quota:delete'),
          onClick: () => {
            confirmAndDelete({
              title: '删除该查询配额？',
              run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
              successMessage: '配额已删除',
            });
          },
        },
      ],
    }),
  ];
  const costColumns: ColumnProps<ReportQueryCostLog>[] = [
    { title: '场景', dataIndex: 'scene', minWidth: 130 },
    { title: '用户 ID', dataIndex: 'userId', width: 100, render: (v) => v || EMPTY_PLACEHOLDER },
    {
      title: '数据集/源',
      width: 130,
      render: (_v, r) =>
        r.datasetId ? `数据集 #${r.datasetId}` : r.datasourceId ? `数据源 #${r.datasourceId}` : EMPTY_PLACEHOLDER,
    },
    {
      title: '排队/执行',
      width: 140,
      align: 'right',
      render: (_v, r) => `${formatCount(r.queuedMs)} / ${formatCount(r.durationMs)} ms`,
    },
    { title: '行数', dataIndex: 'rowCount', width: 110, align: 'right', render: (v: number) => formatCount(v) },
    { title: '字节', dataIndex: 'byteSize', width: 130, align: 'right', render: (v: number) => formatCount(v) },
    { title: '成本', dataIndex: 'costUnits', width: 140, align: 'right', render: (v: number) => formatCostUnits(v) },
    dateTimeColumn('时间', 'occurredAt'),
    {
      title: '状态',
      dataIndex: 'success',
      width: 90,
      fixed: 'right',
      render: (v) => <Tag color={v ? 'green' : 'red'}>{v ? '成功' : '失败'}</Tag>,
    },
  ];
  const trendColumns: ColumnProps<ReportQueryCostTrendPoint>[] = [
    dateColumn('日期', 'bucket'),
    { title: '查询数', dataIndex: 'queries', width: 110, align: 'right', render: (v: number) => formatCount(v) },
    { title: '行数', dataIndex: 'rows', width: 120, align: 'right', render: (v: number) => formatCount(v) },
    { title: '字节', dataIndex: 'bytes', width: 130, align: 'right', render: (v: number) => formatCount(v) },
    { title: '成本', dataIndex: 'costUnits', width: 140, align: 'right', render: (v: number) => formatCostUnits(v) },
    {
      title: '平均耗时',
      dataIndex: 'avgDurationMs',
      width: 120,
      align: 'right',
      render: (v: number) => `${formatCount(v)}ms`,
    },
    {
      title: '排队耗时',
      dataIndex: 'queueMs',
      width: 120,
      align: 'right',
      render: (v: number) => `${formatCount(v)}ms`,
    },
  ];

  return (
    <>
      <SearchToolbar>
        <CreateButton permission="report:query-quota:create" onClick={() => openQuota()}>
          新增配额
        </CreateButton>
      </SearchToolbar>
      {quotasQuery.isError && <Banner type="danger" description="查询配额加载失败" />}
      <ConfigurableTable
        columns={quotaColumns}
        {...listTableProps(quotasQuery, { pagination: buildPagination, empty: <Empty title="暂无查询配额" /> })}
      />

      <Typography.Title heading={5} style={{ marginTop: 20 }}>
        成本与容量趋势
      </Typography.Title>
      <ListSearchToolbar
        filters={
          <>
            <NumberFilter placeholder="数据集 ID" min={1} {...costs.bind('datasetId')} />
            <NumberFilter placeholder="数据源 ID" min={1} {...costs.bind('datasourceId')} />
            <DateRangeFilter {...costs.bind('timeRange')} />
          </>
        }
        onSearch={costs.handleSearch}
        onReset={costs.handleReset}
        actions={<ExportButton entity="report.query-costs" query={costParams} />}
        filterTitle="成本筛选"
      />
      {(statsQuery.isError || trendQuery.isError || costsQuery.isError) && (
        <Banner type="danger" description="查询成本数据加载失败" />
      )}
      {statsQuery.data && (
        <Space spacing={24} style={{ marginBottom: 14 }} wrap>
          <Typography.Text style={{ whiteSpace: 'nowrap' }}>
            查询 {formatCount(statsQuery.data.queries)}
          </Typography.Text>
          <Typography.Text style={{ whiteSpace: 'nowrap' }}>
            成本 {formatCostUnits(statsQuery.data.costUnits)}
          </Typography.Text>
          <Typography.Text style={{ whiteSpace: 'nowrap' }}>
            平均耗时 {formatCount(statsQuery.data.avgDurationMs)}ms
          </Typography.Text>
          <Typography.Text style={{ whiteSpace: 'nowrap' }} type={statsQuery.data.failures ? 'danger' : 'success'}>
            失败 {formatCount(statsQuery.data.failures)}
          </Typography.Text>
          <Typography.Text style={{ whiteSpace: 'nowrap' }}>
            运行 {formatCount(statsQuery.data.capacity.running)} / {formatCount(statsQuery.data.capacity.globalLimit)}
            ，排队 {formatCount(statsQuery.data.capacity.queueDepth)}
          </Typography.Text>
        </Space>
      )}
      <ConfigurableTable
        columns={trendColumns}
        {...listTableProps(trendQuery, { rowKey: 'bucket', empty: <Empty title="暂无成本趋势" /> })}
      />
      <ConfigurableTable
        columns={costColumns}
        empty={<Empty title="暂无查询成本日志" />}
        style={{ marginTop: 16 }}
        {...listTableProps(costsQuery, { pagination: costs.buildPagination })}
      />

      <EditFormModal
        modal={quotaModal}
        width={700}
        formProps={{ onValueChange: (values) => values.scope && setQuotaScope(values.scope as ReportQuotaScope) }}
      >
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Select
              field="scope"
              label="配额范围"
              style={{ width: '100%' }}
              optionList={[
                { value: 'tenant', label: '租户' },
                { value: 'user', label: '用户' },
              ]}
              rules={[{ required: true }]}
            />
          </Col>
          {quotaScope === 'user' && (
            <Col xs={24} md={12}>
              <Form.Select
                field="userId"
                label="用户"
                filter
                style={{ width: '100%' }}
                optionList={toUserOptions(usersQuery.data ?? [])}
                rules={[{ required: true }]}
              />
            </Col>
          )}
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="maxConcurrent"
              label="最大并发"
              min={0}
              style={{ width: '100%' }}
              helpText="0 表示不限"
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="dailyQueryLimit"
              label="日查询上限"
              min={0}
              style={{ width: '100%' }}
              helpText="0 表示不限"
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="dailyRowLimit"
              label="日行数上限"
              min={0}
              style={{ width: '100%' }}
              helpText="0 表示不限"
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="dailyByteLimit"
              label="日字节上限"
              min={0}
              style={{ width: '100%' }}
              helpText="0 表示不限"
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="dailyCostLimit"
              label="日成本上限"
              min={0}
              style={{ width: '100%' }}
              helpText="0 表示不限"
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <FormTimezoneSelect field="resetTimezone" label="重置时区" />
          </Col>
          <Col xs={24} md={12}>
            <Form.Switch field="enabled" label="启用配额" />
          </Col>
        </Row>
      </EditFormModal>

      <SideSheet title="当前查询配额用量" visible={!!usageQuota} width={520} onCancel={() => setUsageQuota(null)}>
        {usageQuery.isError && <Banner type="danger" description="配额用量加载失败" />}
        {usageQuery.data && (
          <Space vertical align="start">
            <Typography.Title heading={5}>
              {usageQuery.data.day} · {usageQuery.data.timezone}
            </Typography.Title>
            <Typography.Text>
              并发：{formatUsage(usageQuery.data.concurrent, usageQuery.data.maxConcurrent)}
            </Typography.Text>
            <Typography.Text>
              查询：{formatUsage(usageQuery.data.queries, usageQuery.data.dailyQueryLimit)}
            </Typography.Text>
            <Typography.Text>行数：{formatUsage(usageQuery.data.rows, usageQuery.data.dailyRowLimit)}</Typography.Text>
            <Typography.Text>
              字节：{formatUsage(usageQuery.data.bytes, usageQuery.data.dailyByteLimit)}
            </Typography.Text>
            <Typography.Text>
              成本：
              {usageQuery.data.dailyCostLimit > 0
                ? `${formatCostUnits(usageQuery.data.costUnits)} / ${formatCostUnits(usageQuery.data.dailyCostLimit)}`
                : `${formatCostUnits(usageQuery.data.costUnits)}（不限）`}
            </Typography.Text>
          </Space>
        )}
      </SideSheet>
    </>
  );
}
