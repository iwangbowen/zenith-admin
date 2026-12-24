/** 用户分析：按操作量排名的用户列表，点击行打开行为时间线 */
import { useMemo, useState } from 'react';
import { Avatar, Empty, Select, SideSheet, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import DateTimeText from '@/components/DateTimeText';
import { dateTimeColumn, useServerTableSort } from '@/utils/table-columns';
import { usePagination } from '@/hooks/usePagination';
import { useAnalyticsUserStats, useAnalyticsUserTimeline } from '@/hooks/queries/analytics';
import { analyticsUserStatsSortFields, type AnalyticsUserStats } from '@zenith/shared/analytics';
import { useBehaviorDays } from './behavior-days-context';
import { useBehaviorScope } from './behavior-scope-context';
import { DAYS_OPTIONS, msToReadable, numberText, sectionStyle } from './analytics-format';
import { SectionHeader } from './analytics-shared';

type UserStatsRow = AnalyticsUserStats['list'][number] & { id: string; rank: number };

function nameOf(user: { username: string | null; userId: number | null; memberId: number | null; distinctId: string }) {
  if (user.username && user.username !== '***') return user.username;
  if (user.memberId != null) return `会员 #${user.memberId}`;
  if (user.userId != null) return `用户 #${user.userId}`;
  return `访客 · ${user.distinctId.slice(0, 12)}`;
}

export default function AnalyticsUsersTab() {
  const [days, setDays] = useBehaviorDays();
  const { siteId, appId, environment } = useBehaviorScope();
  const scopeKey = JSON.stringify([siteId, appId, environment]);
  const [timelineSelection, setTimelineSelection] = useState<
    (Pick<UserStatsRow, 'distinctId' | 'tenantId'> & { scopeKey: string }) | null
  >(null);
  const timelineSubject = timelineSelection?.scopeKey === scopeKey ? timelineSelection : null;
  if (timelineSelection && timelineSelection.scopeKey !== scopeKey) setTimelineSelection(null);
  // 天数切换回到第 1 页（resetKey），不会先用旧页码请求一次
  const { page, pageSize, buildPagination, resetPage } = usePagination({ urlKey: 'analyticsUsers', resetKey: days });
  const { sort, sortColumn, changeSort } = useServerTableSort(analyticsUserStatsSortFields, {
    urlKey: 'analyticsUsers',
    defaultSort: { sortBy: 'totalEvents', sortOrder: 'desc' },
  });
  const userStatsQuery = useAnalyticsUserStats(days, page, pageSize, { siteId, appId, environment }, sort);
  const timelineQuery = useAnalyticsUserTimeline(timelineSubject);
  const data = userStatsQuery.data ?? null;
  const loading = userStatsQuery.isFetching;
  const timeline = timelineQuery.data ?? null;
  const timelineLoading = timelineQuery.isFetching;
  const rows = useMemo<UserStatsRow[]>(
    () =>
      (data?.list ?? []).map((item, index) => ({
        ...item,
        id: `${item.tenantId ?? 0}:${item.distinctId}`,
        rank: (page - 1) * pageSize + index + 1,
      })),
    [data, page, pageSize],
  );
  const openTimeline = (record: UserStatsRow) => {
    setTimelineSelection({ scopeKey, distinctId: record.distinctId, tenantId: record.tenantId });
  };

  const columns: ColumnProps<UserStatsRow>[] = [
    {
      title: '用户',
      dataIndex: 'username',
      width: 210,
      render: (_value, record) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Avatar size="small" color={record.userId == null ? 'grey' : 'blue'}>
            {(record.username || '访').slice(0, 1).toUpperCase()}
          </Avatar>
          <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ flex: 1, minWidth: 0 }}>
            {nameOf(record)}
          </Typography.Text>
          <Typography.Text type="tertiary" size="small" style={{ flexShrink: 0 }}>
            #{record.rank}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: '总操作',
      align: 'right',
      dataIndex: 'totalEvents',
      width: 130,
      ...sortColumn('totalEvents'),
      render: (_value, record) => <Typography.Text strong>{numberText(record.totalEvents)}</Typography.Text>,
    },
    { title: '页面访问', dataIndex: 'pageViews', width: 110, ...sortColumn('pageViews') },
    { title: '访问页面数', dataIndex: 'uniquePages', width: 120, ...sortColumn('uniquePages') },
    { title: '功能使用', dataIndex: 'featureUses', width: 110, ...sortColumn('featureUses') },
    {
      title: '总停留',
      dataIndex: 'totalDwellMs',
      width: 130,
      align: 'right',
      ...sortColumn('totalDwellMs'),
      render: (_value, record) => msToReadable(record.totalDwellMs),
    },
    { ...dateTimeColumn('最近活跃', 'lastActiveAt', { fixed: 'right' }), ...sortColumn('lastActiveAt') },
  ];

  return (
    <div style={sectionStyle}>
      <SectionHeader
        title="用户分析"
        description={`覆盖用户 ${numberText(data?.total ?? 0)}`}
        extra={
          <Select value={days} optionList={DAYS_OPTIONS} onChange={(v) => setDays(Number(v))} style={{ width: 120 }} />
        }
      />
      <ConfigurableTable<UserStatsRow>
        bordered
        columns={columns}
        dataSource={rows}
        loading={loading}
        rowKey="id"
        onRefresh={() => void userStatsQuery.refetch()}
        refreshLoading={loading}
        onChange={(change) => changeSort(change, resetPage)}
        pagination={buildPagination(data?.total ?? 0)}
        onRow={(record) => ({
          onClick: () => {
            if (record) openTimeline(record);
          },
          style: { cursor: 'pointer' },
        })}
      />
      <SideSheet
        title="用户行为时间线"
        visible={timelineSubject != null}
        width={560}
        onCancel={() => setTimelineSelection(null)}
      >
        {timelineLoading && !timeline ? (
          <PageLoading inline />
        ) : !timeline ? (
          <Empty description="暂无时间线" />
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            <div>
              <Typography.Title heading={5} style={{ margin: 0 }}>
                {nameOf(timeline)}
              </Typography.Title>
              <Typography.Text type="tertiary">
                共 {numberText(timeline.totalEvents)} 次行为 · <DateTimeText value={timeline.firstSeenAt} /> 至{' '}
                <DateTimeText value={timeline.lastSeenAt} />
              </Typography.Text>
            </div>
            {timeline.items.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '120px minmax(0, 1fr)',
                  gap: 12,
                  position: 'relative',
                }}
              >
                <Typography.Text type="tertiary" size="small">
                  <DateTimeText value={item.createdAt} />
                </Typography.Text>
                <div>
                  <Tag color="blue">{item.eventType}</Tag>
                  <Typography.Text strong style={{ marginLeft: 8 }}>
                    {item.eventName || item.elementLabel || item.pageTitle || item.pagePath}
                  </Typography.Text>
                  <div>
                    <Typography.Text type="tertiary" size="small">
                      {item.componentArea || '页面'} · {item.pagePath} · {msToReadable(item.durationMs)}
                    </Typography.Text>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SideSheet>
    </div>
  );
}
