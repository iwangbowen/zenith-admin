import { Tabs, TabPane } from '@douyinfe/semi-ui';
import { useEffect } from 'react';
import { optionalNumberField, optionalStringField, usePageSearch } from '@/lib/page-search';
import { usePageLocation } from '@/lib/page-route-context';
import { encodeListFilters } from '@/lib/list-url-state';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useListUrl } from '@/hooks/useListUrl';
import { useReplaceRouterSearchBatch } from '@/hooks/useReplaceRouterSearch';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { ExceptionAlertLogsTab, ExceptionAlertsTab } from './ExceptionAlertsTab';
import { ExceptionEventsTab } from './ExceptionEventsTab';
import { ExceptionIssuesTab } from './ExceptionIssuesTab';
import {
  EXCEPTION_EVENT_FILTERS,
  EXCEPTION_EVENTS_URL_KEY,
  EXCEPTION_ISSUE_FILTERS,
  EXCEPTION_ISSUES_URL_KEY,
} from './exception-log-search';

const TABS = ['issues', 'events', 'alerts', 'alertlogs'] as const;
const exceptionSearch = {
  issue: optionalNumberField({ integer: true, positive: true }),
  correlationId: optionalStringField(),
  keyword: optionalStringField(),
};

/**
 * 异常日志（服务端异常）：与「数据分析 → 错误监控」共用 Issue 模型，这里只看 source = 'server'。
 * 分组 = 同一指纹的异常；事件 = 每次发生（带堆栈 / 请求快照 / 链路 ID）；告警规则固定服务端来源。
 */
export default function ExceptionLogsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(TABS, 'issues');
  const { pathname } = usePageLocation();
  const replaceBatch = useReplaceRouterSearchBatch();
  const { values, set: setSearch } = usePageSearch(exceptionSearch);
  const eventsUrl = useListUrl(EXCEPTION_EVENTS_URL_KEY);
  const issuesUrl = useListUrl(EXCEPTION_ISSUES_URL_KEY);
  useEffect(() => {
    if (values.issue !== undefined && !values.correlationId?.trim() && activeTab !== 'issues') setActiveTab('issues');
  }, [activeTab, values.issue, values.correlationId, setActiveTab]);
  useListDeepLink(
    ['correlationId', 'keyword'],
    (params) => {
      const correlationId = params.correlationId?.trim();
      const keyword = params.keyword?.trim();
      if (correlationId) {
        const filters = encodeListFilters({ ...EXCEPTION_EVENT_FILTERS, correlationId }, EXCEPTION_EVENT_FILTERS);
        eventsUrl.update({ filters, page: null }, true);
        setSearch({ issue: undefined }, { replace: true });
      } else if (keyword) {
        const filters = encodeListFilters({ ...EXCEPTION_ISSUE_FILTERS, keyword }, EXCEPTION_ISSUE_FILTERS);
        issuesUrl.update({ filters, page: null }, true);
      }
    },
    {
      getNextParams: ({ correlationId, keyword }) => {
        if (correlationId?.trim()) return { tab: 'events' };
        return keyword?.trim() ? { tab: 'issues' } : undefined;
      },
    },
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={(key) =>
          replaceBatch(pathname, () => {
            setActiveTab(key as typeof activeTab);
            if (key !== 'issues') setSearch({ issue: undefined }, { replace: true });
          })
        }
        type="line"
        lazyRender
        keepDOM={false}
      >
        <TabPane tab="异常 Issue" itemKey="issues">
          <ExceptionIssuesTab
            active={activeTab === 'issues'}
            detailGroupId={values.issue}
            onDetailChange={(issue) => setSearch({ issue }, { replace: true })}
          />
        </TabPane>
        <TabPane tab="异常事件" itemKey="events">
          <ExceptionEventsTab active={activeTab === 'events'} />
        </TabPane>
        <TabPane tab="告警规则" itemKey="alerts">
          <ExceptionAlertsTab active={activeTab === 'alerts'} />
        </TabPane>
        <TabPane tab="告警历史" itemKey="alertlogs">
          <ExceptionAlertLogsTab active={activeTab === 'alertlogs'} />
        </TabPane>
      </Tabs>
    </div>
  );
}
