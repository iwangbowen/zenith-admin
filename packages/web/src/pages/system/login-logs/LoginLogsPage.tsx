import { Tabs, TabPane } from '@douyinfe/semi-ui';
import { ListSearchToolbar } from '@/components/list-page';
import ExportButton from '@/components/ExportButton';
import { LoginLogsTable } from '@/components/logs/LoginLogsTable';
import { ClearLogsButtons, ClearLogsModal } from '@/components/logs/ClearLogsControl';
import { useClearLogs } from '@/hooks/useClearLogs';
import { usePermission } from '@/hooks/usePermission';
import { formatDateTimeRangeForApi, parseDateTimeParam } from '@/utils/date';
import LoginLogStatsPanel from './LoginLogStatsPanel';
import { loginLogKeys, useCleanLoginLogs, useLoginLogList } from '@/hooks/queries/login-logs';
import { enumValueOf } from '@zenith/shared/core';
import {
  LOGIN_AUTH_PROTOCOL_OPTIONS,
  LOGIN_AUTH_PROTOCOLS,
  LOGIN_EVENT_TYPE_OPTIONS,
  LOGIN_EVENT_TYPES,
  LOGIN_STATUS_OPTIONS,
  LOGIN_STATUSES,
  loginLogSortFields,
} from '@zenith/shared/identity';
import { useServerTableSort } from '@/utils/table-columns';
import { useListSearch } from '@/hooks/useListSearch';
import { DateRangeFilter, FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { useListDeepLink } from '@/hooks/useListDeepLink';

function parseLoginLogLink(params: Record<string, string>) {
  const eventType = enumValueOf(LOGIN_EVENT_TYPES, params.eventType);
  const status = enumValueOf(LOGIN_STATUSES, params.status);
  const startTime = parseDateTimeParam(params.startTime);
  const endTime = parseDateTimeParam(params.endTime);
  const timeRange: [Date, Date] | null = startTime && endTime && startTime <= endTime ? [startTime, endTime] : null;
  return eventType || status || timeRange ? { eventType, status, timeRange } : undefined;
}

export default function LoginLogsPage() {
  const { hasPermission } = usePermission();
  const [activeTab, setActiveTab] = useUrlTabState(['list', 'stats'] as const, 'list');
  interface SearchParams {
    username: string;
    eventType?: string;
    status?: string;
    authProtocol?: string;
    timeRange: [Date, Date] | null;
  }

  const defaultParams: SearchParams = {
    username: '',
    eventType: undefined,
    status: undefined,
    authProtocol: undefined,
    timeRange: null,
  };

  const {
    page,
    pageSize,
    setPage,
    buildPagination,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<SearchParams>({ urlKey: 'list', defaults: defaultParams, listKey: loginLogKeys.lists });
  // 首页登录趋势图表和「今日登录」卡片下钻：按事件、状态与某天预置筛选，消费后即从地址栏移除；
  // 同时在同一次导航里把页签切回列表——深链要看的是记录，停在上次离开的「统计分析」页签会看不到结果
  useListDeepLink(
    ['eventType', 'status', 'startTime', 'endTime'],
    (params) => {
      const linkedFilters = parseLoginLogLink(params);
      if (linkedFilters) applySearch({ ...defaultParams, ...linkedFilters });
    },
    { getNextParams: (params) => (parseLoginLogLink(params) ? { tab: 'list' } : undefined) },
  );
  // 已提交筛选 → 契约查询参数：列表与导出共用同一份映射
  const filterQuery = useFilterQuery({
    username: submittedParams.username,
    eventType: enumValueOf(LOGIN_EVENT_TYPES, submittedParams.eventType),
    status: enumValueOf(LOGIN_STATUSES, submittedParams.status),
    authProtocol: enumValueOf(LOGIN_AUTH_PROTOCOLS, submittedParams.authProtocol),
    ...formatDateTimeRangeForApi(submittedParams.timeRange),
  });
  const { sort, sortColumn, changeSort } = useServerTableSort(loginLogSortFields, {
    urlKey: 'list',
    defaultSort: { sortBy: 'createdAt', sortOrder: 'desc' },
  });
  const listQuery = useLoginLogList({ page, pageSize, ...filterQuery, ...sort });
  const data = listQuery.data?.list ?? [];
  const total = listQuery.data?.total ?? 0;
  const cleanLogsMutation = useCleanLoginLogs();
  const clearLogsLoading = cleanLogsMutation.isPending;
  const clearLogs = useClearLogs({
    clean: (days) => cleanLogsMutation.mutateAsync({ query: { days } }),
    onCleared: () => setPage(1),
  });

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        lazyRender
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as typeof activeTab)}
      >
        <TabPane tab="日志列表" itemKey="list">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="用户名 / 昵称" {...bindKeyword('username')} width={180} />}
            filters={
              <>
                <FilterSelect placeholder="全部事件" items={LOGIN_EVENT_TYPE_OPTIONS} {...bind('eventType')} />
                <FilterSelect
                  placeholder="全部登录方式"
                  items={LOGIN_AUTH_PROTOCOL_OPTIONS}
                  width={160}
                  {...bind('authProtocol')}
                />
                <StatusSelect items={LOGIN_STATUS_OPTIONS} {...bind('status')} />
                <DateRangeFilter {...bind('timeRange')} />
              </>
            }
            onSearch={handleSearch}
            onReset={handleReset}
            actions={
              <>
                <ExportButton entity="system.login-logs" query={filterQuery} />
                {hasPermission('system:log:login:clean') && (
                  <ClearLogsButtons allowClearAll loading={clearLogsLoading} onClear={clearLogs.openClearModal} />
                )}
              </>
            }
            filterTitle="登录日志筛选"
            actionTitle="日志操作"
          />

          <LoginLogsTable
            dataSource={data}
            loading={listQuery.isFetching}
            onRefresh={() => void listQuery.refetch()}
            onChange={(change) => changeSort(change, () => setPage(1))}
            sortColumn={sortColumn}
            pagination={buildPagination(total)}
          />
        </TabPane>
        <TabPane tab="统计分析" itemKey="stats">
          <LoginLogStatsPanel />
        </TabPane>
      </Tabs>
      <ClearLogsModal logName="登录日志" control={clearLogs} />
    </div>
  );
}
