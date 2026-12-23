import { List, Space, Tag, Typography } from '@douyinfe/semi-ui';
import { enumValueOf } from '@zenith/shared/core';
import { NOTIFY_CHANNEL_LABELS } from '@zenith/shared/messaging';
import {
  REPORT_DELIVERY_STATUSES,
  REPORT_DELIVERY_STATUS_LABELS,
  REPORT_DELIVERY_STATUS_OPTIONS,
  REPORT_DELIVERY_TRIGGER_LABELS,
  reportDeliveryRunContract,
  type ReportDeliveryAttempt,
  type ReportDeliveryRun,
  type ReportDeliveryStatus,
} from '@zenith/shared/report';
import ConfigurableTable from '@/components/ConfigurableTable';
import { ListSearchToolbar } from '@/components/list-page';
import { StatusSelect } from '@/components/search-filters';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useListPage } from '@/hooks/useListPage';
import { useReportDeliveryRunList } from '@/hooks/queries/report-subscriptions';
import { formatDurationMs } from '@/utils/format';
import { dateTimeColumn, renderEllipsis, useServerTableSort } from '@/utils/table-columns';

const STATUS_COLORS: Record<ReportDeliveryStatus, 'grey' | 'blue' | 'green' | 'orange' | 'red'> = {
  pending: 'grey',
  running: 'blue',
  success: 'green',
  partial: 'orange',
  failed: 'red',
  cancelled: 'grey',
};

const errorStyle = { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;

function renderDeliveryDetails(record?: ReportDeliveryRun) {
  if (!record) return null;

  return (
    <div>
      {record.errorMessage?.trim() && (
        <>
          <Typography.Text strong>投递错误</Typography.Text>
          <Typography.Paragraph type="danger" style={errorStyle}>
            {record.errorMessage}
          </Typography.Paragraph>
        </>
      )}
      {!!record.attempts?.length && (
        <List<ReportDeliveryAttempt>
          size="small"
          header={<Typography.Text strong>投递尝试</Typography.Text>}
          dataSource={record.attempts}
          renderItem={(attempt) => (
            <List.Item key={attempt.id}>
              <div style={{ minWidth: 0 }}>
                <Space spacing={8} wrap>
                  <Typography.Text>
                    第 {attempt.attempt} 次 ·{' '}
                    {NOTIFY_CHANNEL_LABELS[attempt.channel === 'inApp' ? 'inapp' : attempt.channel]}
                  </Typography.Text>
                  <Tag size="small" color={STATUS_COLORS[attempt.status]}>
                    {REPORT_DELIVERY_STATUS_LABELS[attempt.status]}
                  </Tag>
                  <Typography.Text type="tertiary">耗时 {formatDurationMs(attempt.durationMs)}</Typography.Text>
                </Space>
                {attempt.errorMessage?.trim() && (
                  <Typography.Paragraph type="danger" style={errorStyle}>
                    {attempt.errorMessage}
                  </Typography.Paragraph>
                )}
              </div>
            </List.Item>
          )}
        />
      )}
    </div>
  );
}

export default function SubscriptionRunsView({ active }: Readonly<{ active: boolean }>) {
  const { sort, sortColumn, changeSort } = useServerTableSort(['startedAt', 'completedAt', 'nextRetryAt'] as const, {
    urlKey: 'subscriptionRuns',
  });
  const page = useListPage({
    urlKey: 'subscriptionRuns',
    op: reportDeliveryRunContract.list,
    useList: useReportDeliveryRunList,
    enabled: active,
    extraQuery: sort,
    table: { empty: '暂无投递记录' },
  });
  useListDeepLink(['status'], (picked) =>
    page.applySearch({ status: enumValueOf(REPORT_DELIVERY_STATUSES, picked.status) }),
  );
  return (
    <>
      <ListSearchToolbar
        page={page}
        filters={['status']}
        overrides={{
          status: (list) => <StatusSelect items={REPORT_DELIVERY_STATUS_OPTIONS} {...list.bind('status')} />,
        }}
      />
      <ConfigurableTable<ReportDeliveryRun>
        {...page.tableProps}
        hideExpandedColumn
        rowExpandable={(record) => Boolean(record?.attempts?.length || record?.errorMessage?.trim())}
        expandedRowRender={renderDeliveryDetails}
        onChange={(change) => changeSort(change, () => page.setPage(1))}
        columns={[
          { title: 'ID', dataIndex: 'id', width: 110 },
          { title: '投递目标', dataIndex: 'targetName', minWidth: 180, render: renderEllipsis },
          {
            title: '触发方式',
            dataIndex: 'triggerType',
            width: 100,
            render: (value: ReportDeliveryRun['triggerType']) => REPORT_DELIVERY_TRIGGER_LABELS[value],
          },
          { ...dateTimeColumn('开始时间', 'startedAt'), ...sortColumn('startedAt') },
          { ...dateTimeColumn('完成时间', 'completedAt'), ...sortColumn('completedAt') },
          { ...dateTimeColumn('下次重试', 'nextRetryAt'), ...sortColumn('nextRetryAt') },
          {
            title: '状态',
            dataIndex: 'status',
            width: 100,
            fixed: 'right',
            render: (status: ReportDeliveryStatus) => (
              <Tag color={STATUS_COLORS[status]}>{REPORT_DELIVERY_STATUS_LABELS[status]}</Tag>
            ),
          },
        ]}
      />
    </>
  );
}
