/**
 * 数据管理 → 接入诊断：按站点 / 应用 / 环境查看收发、去重、拒收与延迟，
 * 并支持按 eventId 回查「接收 → 入库 / 拒收」链路。
 */
import { useState } from 'react';
import { Button, Descriptions, Empty, Input, Spin, Switch, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { SearchToolbar } from '@/components/SearchToolbar';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { ResetButton, SearchButton } from '@/components/toolbar-controls';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { StatCard, StatGrid, StatGridSkeleton } from '@/components/charts/StatCard';
import { AppModal } from '@/components/AppModal';
import { useListSearch } from '@/hooks/useListSearch';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import {
  useAnalyticsIngestDiagnostics,
  useAnalyticsIngestLookup,
  useAnalyticsIngestReceipts,
} from '@/hooks/queries/analytics';
import {
  ANALYTICS_ENVIRONMENT_OPTIONS,
  ANALYTICS_EVENT_SOURCE_LABELS,
  ANALYTICS_INGEST_RECEIPT_STATUS_LABELS,
  ANALYTICS_INGEST_RECEIPT_STATUS_OPTIONS,
  ANALYTICS_INGEST_REJECTION_REASON_LABELS,
} from '@zenith/shared/analytics';
import type { AnalyticsEnvironment, AnalyticsIngestReceiptStatus } from '@zenith/shared/analytics';
import { dateColumn, dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { formatDurationMs } from '@/utils/format';

const PAGE_SIZE = 20;
const DAY_OPTIONS = [7, 14, 30, 90].map((value) => ({ value, label: `近 ${value} 天` }));

const RECEIPT_STATUS_COLORS: Record<AnalyticsIngestReceiptStatus, 'orange' | 'red'> = {
  duplicate: 'orange',
  rejected: 'red',
};

function formatRate(value: number) {
  return `${value}%`;
}

function reasonLabel(reason: string | null | undefined) {
  if (!reason) return EMPTY_PLACEHOLDER;
  return ANALYTICS_INGEST_REJECTION_REASON_LABELS[reason] ?? reason;
}

interface DiagnosticsFilter {
  days: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
  includeTest: boolean;
}

const defaultFilter: DiagnosticsFilter = { days: 7, appId: undefined, environment: undefined, includeTest: false };

interface ReceiptFilter {
  status?: AnalyticsIngestReceiptStatus;
  reason?: string;
}

export default function AnalyticsIngestTab({ canReadDetail }: Readonly<{ canReadDetail: boolean }>) {
  const [draft, setDraft] = useState<DiagnosticsFilter>(defaultFilter);
  const [applied, setApplied] = useState<DiagnosticsFilter>(defaultFilter);
  const [lookupInput, setLookupInput] = useState('');
  const [lookupId, setLookupId] = useState<string | null>(null);
  const [lookupVisible, setLookupVisible] = useState(false);

  const diagnostics = useAnalyticsIngestDiagnostics({
    days: applied.days,
    appId: applied.appId,
    environment: applied.environment,
    includeTest: applied.includeTest || undefined,
  });

  const receipts = useListSearch<ReceiptFilter>({
    urlKey: 'analyticsIngest',
    defaults: { status: undefined, reason: '' },
    listKey: ['analytics', 'data', 'ingest-receipts'],
    pageSize: PAGE_SIZE,
  });
  const receiptFilter = useFilterQuery({
    status: receipts.submittedParams.status,
    reason: receipts.submittedParams.reason,
  });
  const receiptQuery = useAnalyticsIngestReceipts({
    page: receipts.page,
    pageSize: receipts.pageSize,
    ...receiptFilter,
  });

  const lookup = useAnalyticsIngestLookup(lookupId);
  const lookupData = lookup.data;

  const summary = diagnostics.data?.summary;
  const series = diagnostics.data?.series ?? [];
  const breakdown = diagnostics.data?.breakdown ?? [];
  const rejections = diagnostics.data?.rejections ?? [];
  const receiptItems = receiptQuery.data?.list ?? [];
  const receiptTotal = receiptQuery.data?.total ?? 0;

  const seriesColumns: ColumnProps<(typeof series)[number]>[] = [
    dateColumn('日期', 'statDate'),
    { title: '站点', dataIndex: 'siteName', width: 160, render: (value: string | null) => value ?? EMPTY_PLACEHOLDER },
    { title: '应用', dataIndex: 'appId', width: 120, render: renderEllipsis },
    {
      title: '环境',
      dataIndex: 'environment',
      width: 110,
      render: (value: AnalyticsEnvironment) =>
        ANALYTICS_ENVIRONMENT_OPTIONS.find((item) => item.value === value)?.label ?? value,
    },
    {
      title: '来源',
      dataIndex: 'source',
      width: 110,
      render: (value: keyof typeof ANALYTICS_EVENT_SOURCE_LABELS) => ANALYTICS_EVENT_SOURCE_LABELS[value],
    },
    {
      title: '流量',
      dataIndex: 'isTest',
      width: 90,
      render: (value: boolean) =>
        value ? (
          <Tag color="violet" size="small">
            测试
          </Tag>
        ) : (
          <Tag color="green" size="small">
            真实
          </Tag>
        ),
    },
    { title: '接收', dataIndex: 'received', width: 90 },
    { title: '入库', dataIndex: 'inserted', width: 90 },
    { title: '重复', dataIndex: 'duplicate', width: 90 },
    { title: '拒收', dataIndex: 'rejected', width: 90 },
    {
      title: '平均延迟',
      dataIndex: 'avgLatencyMs',
      width: 110,
      render: (value: number | null) => (value == null ? EMPTY_PLACEHOLDER : formatDurationMs(value)),
    },
  ];

  const breakdownColumns: ColumnProps<(typeof breakdown)[number]>[] = [
    { title: '站点', dataIndex: 'siteName', width: 160, render: (value: string | null) => value ?? EMPTY_PLACEHOLDER },
    { title: '应用', dataIndex: 'appId', width: 120, render: renderEllipsis },
    {
      title: '环境',
      dataIndex: 'environment',
      width: 110,
      render: (value: AnalyticsEnvironment) =>
        ANALYTICS_ENVIRONMENT_OPTIONS.find((item) => item.value === value)?.label ?? value,
    },
    { title: '接收', dataIndex: 'received', width: 90 },
    { title: '入库', dataIndex: 'inserted', width: 90 },
    { title: '重复', dataIndex: 'duplicate', width: 90 },
    { title: '重复率', dataIndex: 'duplicateRate', width: 100, render: formatRate },
    { title: '拒收', dataIndex: 'rejected', width: 90 },
    { title: '拒收率', dataIndex: 'rejectionRate', width: 100, render: formatRate },
    {
      title: '平均延迟',
      dataIndex: 'avgLatencyMs',
      width: 110,
      render: (value: number | null) => (value == null ? EMPTY_PLACEHOLDER : formatDurationMs(value)),
    },
    dateTimeColumn('最后上报', 'lastReceivedAt'),
  ];

  const receiptColumns: ColumnProps<(typeof receiptItems)[number]>[] = [
    dateTimeColumn('最后上报', 'lastReceivedAt'),
    {
      title: '结果',
      dataIndex: 'status',
      width: 90,
      render: (value: AnalyticsIngestReceiptStatus) => (
        <Tag color={RECEIPT_STATUS_COLORS[value]} size="small">
          {ANALYTICS_INGEST_RECEIPT_STATUS_LABELS[value]}
        </Tag>
      ),
    },
    { title: '原因', dataIndex: 'reason', width: 190, render: (value: string | null) => reasonLabel(value) },
    {
      title: '事件名',
      dataIndex: 'eventName',
      width: 170,
      render: (value: string | null) => value ?? EMPTY_PLACEHOLDER,
    },
    { title: '应用', dataIndex: 'appId', width: 110, render: renderEllipsis },
    {
      title: '环境',
      dataIndex: 'environment',
      width: 100,
      render: (value: AnalyticsEnvironment) =>
        ANALYTICS_ENVIRONMENT_OPTIONS.find((item) => item.value === value)?.label ?? value,
    },
    { title: '尝试', dataIndex: 'attempts', width: 80 },
    {
      title: '流量',
      dataIndex: 'isTest',
      width: 80,
      render: (value: boolean) =>
        value ? (
          <Tag color="violet" size="small">
            测试
          </Tag>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '',
      width: 90,
      render: (_: unknown, record) => (
        <Button
          theme="borderless"
          size="small"
          onClick={() => {
            setLookupInput(record.eventId);
            setLookupId(record.eventId);
            setLookupVisible(true);
          }}
        >
          查链路
        </Button>
      ),
    },
  ];

  const apply = () => setApplied({ ...draft, appId: draft.appId?.trim() || undefined });
  const reset = () => {
    setDraft(defaultFilter);
    setApplied(defaultFilter);
  };

  const openLookup = () => {
    const eventId = lookupInput.trim();
    if (!eventId) return;
    setLookupId(eventId);
    setLookupVisible(true);
  };

  return (
    <div>
      <SearchToolbar
        primary={
          <>
            <FilterSelect
              items={DAY_OPTIONS}
              value={draft.days}
              onChange={(value) => setDraft((prev) => ({ ...prev, days: Number(value) || 7 }))}
              placeholder="统计区间"
            />
            <KeywordInput
              placeholder="应用 ID"
              value={draft.appId ?? ''}
              onChange={(value) => setDraft((prev) => ({ ...prev, appId: value || undefined }))}
            />
            <SearchButton onClick={apply} />
          </>
        }
        filters={
          <>
            <FilterSelect
              items={ANALYTICS_ENVIRONMENT_OPTIONS}
              value={draft.environment}
              onChange={(value) =>
                setDraft((prev) => ({ ...prev, environment: value as AnalyticsEnvironment | undefined }))
              }
              placeholder="全部环境"
            />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Switch
                checked={draft.includeTest}
                onChange={(checked) => setDraft((prev) => ({ ...prev, includeTest: checked }))}
              />
              <Typography.Text>包含测试流量</Typography.Text>
            </span>
          </>
        }
        actions={<ResetButton onClick={reset} />}
        onFilterApply={apply}
        onFilterReset={reset}
      />

      {diagnostics.isLoading ? (
        <StatGridSkeleton count={6} />
      ) : (
        <StatGrid>
          <StatCard title="接收事件" value={summary?.received ?? 0} />
          <StatCard title="实际入库" value={summary?.inserted ?? 0} />
          <StatCard title="重复" value={summary?.duplicate ?? 0} sub={`占比 ${summary?.duplicateRate ?? 0}%`} />
          <StatCard title="拒收" value={summary?.rejected ?? 0} sub={`占比 ${summary?.rejectionRate ?? 0}%`} />
          <StatCard
            title="平均延迟"
            value={summary?.avgLatencyMs == null ? EMPTY_PLACEHOLDER : formatDurationMs(summary.avgLatencyMs)}
            sub={summary?.maxLatencyMs == null ? undefined : `最大 ${formatDurationMs(summary.maxLatencyMs)}`}
          />
          <StatCard title="最后上报" value={summary?.lastReceivedAt ?? EMPTY_PLACEHOLDER} />
        </StatGrid>
      )}

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        按站点 / 应用 / 环境
      </Typography.Title>
      <ConfigurableTable
        bordered
        rowKey={(record) => (record ? `${record.siteId ?? 'none'}-${record.appId}-${record.environment}` : '')}
        loading={diagnostics.isFetching}
        columns={breakdownColumns}
        dataSource={breakdown}
        onRefresh={() => void diagnostics.refetch()}
        refreshLoading={diagnostics.isFetching}
        pagination={false}
        empty="所选区间暂无采集数据"
      />

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        每日明细
      </Typography.Title>
      <ConfigurableTable
        bordered
        rowKey={(record) =>
          record
            ? `${record.statDate}-${record.siteId ?? 'none'}-${record.appId}-${record.environment}-${record.source}-${record.isTest ? 1 : 0}`
            : ''
        }
        loading={diagnostics.isFetching}
        columns={seriesColumns}
        dataSource={series}
        onRefresh={() => void diagnostics.refetch()}
        refreshLoading={diagnostics.isFetching}
        pagination={false}
        empty="所选区间暂无采集数据"
        scroll={{ y: 360 }}
      />

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        拒收原因
      </Typography.Title>
      {rejections.length === 0 ? (
        <Empty description="所选区间暂无拒收" />
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
          {rejections.map((item) => (
            <Tag key={item.reason} color="red" size="large">
              {reasonLabel(item.reason)} · {item.count}
            </Tag>
          ))}
        </div>
      )}

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        未入库回执
      </Typography.Title>
      {canReadDetail && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <FilterSelect
              items={ANALYTICS_INGEST_RECEIPT_STATUS_OPTIONS}
              {...receipts.bind('status')}
              placeholder="全部结果"
            />
            <KeywordInput placeholder="拒收原因" {...receipts.bindKeyword('reason')} onSearch={receipts.handleSearch} />
            <SearchButton onClick={receipts.handleSearch} />
            <ResetButton onClick={receipts.handleReset} />
            <span style={{ flex: 1 }} />
            <Input
              placeholder="按 eventId 查链路"
              value={lookupInput}
              onChange={setLookupInput}
              style={{ width: 320 }}
              onEnterPress={openLookup}
            />
            <Button onClick={openLookup} disabled={!lookupInput.trim()}>
              查询
            </Button>
          </div>

          <ConfigurableTable
            bordered
            rowKey="id"
            loading={receiptQuery.isFetching}
            columns={receiptColumns}
            dataSource={receiptItems}
            onRefresh={() => void receiptQuery.refetch()}
            refreshLoading={receiptQuery.isFetching}
            pagination={receipts.buildPagination(receiptTotal)}
            empty="暂无未入库回执"
          />
        </>
      )}

      <AppModal
        title="采集链路"
        visible={lookupVisible}
        onCancel={() => setLookupVisible(false)}
        footer={null}
        width={720}
        closeOnEsc
      >
        <Spin spinning={lookup.isFetching}>
          {lookupData ? (
            <Descriptions
              column={1}
              data={[
                { key: 'Event ID', value: lookupData.eventId },
                {
                  key: '接收结果',
                  value:
                    lookupData.status === 'accepted'
                      ? '已入库'
                      : lookupData.status === 'duplicate'
                        ? '重复（已去重）'
                        : '拒收',
                },
                { key: '原因', value: reasonLabel(lookupData.reason) },
                { key: '事件名', value: lookupData.eventName ?? EMPTY_PLACEHOLDER },
                { key: '应用', value: lookupData.appId },
                {
                  key: '环境',
                  value:
                    ANALYTICS_ENVIRONMENT_OPTIONS.find((item) => item.value === lookupData.environment)?.label ??
                    lookupData.environment,
                },
                { key: '来源', value: ANALYTICS_EVENT_SOURCE_LABELS[lookupData.source] },
                { key: '测试流量', value: lookupData.isTest ? '是' : '否' },
                { key: '服务端接收', value: lookupData.receivedAt },
                { key: '客户端时间', value: lookupData.clientTimestamp ?? EMPTY_PLACEHOLDER },
                {
                  key: '接收延迟',
                  value: lookupData.latencyMs == null ? EMPTY_PLACEHOLDER : formatDurationMs(lookupData.latencyMs),
                },
                { key: '上报次数', value: String(lookupData.attempts) },
              ]}
            />
          ) : lookup.isError ? (
            <Empty description="未找到该 eventId 的采集记录" />
          ) : null}
        </Spin>
      </AppModal>
    </div>
  );
}
