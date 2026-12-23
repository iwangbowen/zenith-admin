/**
 * 行为分析入口：仅负责页面级 Tab 编排与统计天数上下文，各 Tab 实现见同目录 AnalyticsXxxTab.tsx，
 * 共用格式化 / 小组件见 analytics-format.ts 与 analytics-shared.tsx。
 */
import { lazy, Suspense } from 'react';
import { TabPane, Tabs } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { BehaviorDaysProvider } from './behavior-days-context';
import { BehaviorScopeProvider } from './behavior-scope-context';
import { BehaviorScopeBar } from './BehaviorScopeBar';

const AnalyticsEventQueryTab = lazy(() => import('./AnalyticsEventQueryTab'));
const AnalyticsExperimentsTab = lazy(() => import('./AnalyticsExperimentsTab'));
const AnalyticsAcquisitionTab = lazy(() => import('./AnalyticsAcquisitionTab'));
const AnalyticsOverviewTab = lazy(() => import('./AnalyticsOverviewTab'));
const AnalyticsRealtimeTab = lazy(() => import('./AnalyticsRealtimeTab'));
const AnalyticsDwellTab = lazy(() => import('./AnalyticsDwellTab'));
const AnalyticsFeatureTab = lazy(() => import('./AnalyticsFeatureTab'));
const AnalyticsSessionsTab = lazy(() => import('./AnalyticsSessionsTab'));
const AnalyticsFunnelTab = lazy(() => import('./AnalyticsFunnelTab'));
const AnalyticsRetentionTab = lazy(() => import('./AnalyticsRetentionTab'));
const AnalyticsPathTab = lazy(() => import('./AnalyticsPathTab'));
const AnalyticsUsersTab = lazy(() => import('./AnalyticsUsersTab'));
const AnalyticsHeatmapTab = lazy(() => import('./AnalyticsHeatmapTab'));
const AnalyticsPerfTab = lazy(() => import('./AnalyticsPerfTab'));
const AnalyticsMetricTab = lazy(() => import('./AnalyticsMetricTab'));

const BEHAVIOR_TABS = [
  'overview',
  'realtime',
  'perf',
  'event-query',
  'metric',
  'experiments',
  'dwell',
  'feature',
  'sessions',
  'funnel',
  'retention',
  'path',
  'users',
  'heatmap',
  'acquisition',
] as const;

export default function AnalyticsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(BEHAVIOR_TABS, 'overview');

  return (
    <div className="page-container page-tabs-page zx-flat-panels">
      <BehaviorDaysProvider>
        <BehaviorScopeProvider>
          <BehaviorScopeBar />
          <Tabs
            collapsible="auto"
            type="line"
            lazyRender
            keepDOM={false}
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as (typeof BEHAVIOR_TABS)[number])}
          >
            <TabPane tab="概览" itemKey="overview">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsOverviewTab />
              </Suspense>
            </TabPane>
            <TabPane tab="实时" itemKey="realtime">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsRealtimeTab />
              </Suspense>
            </TabPane>
            <TabPane tab="性能" itemKey="perf">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsPerfTab />
              </Suspense>
            </TabPane>
            <TabPane tab="指标" itemKey="metric">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsMetricTab />
              </Suspense>
            </TabPane>
            <TabPane tab="事件分析" itemKey="event-query">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsEventQueryTab />
              </Suspense>
            </TabPane>
            <TabPane tab="A/B 实验" itemKey="experiments">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsExperimentsTab />
              </Suspense>
            </TabPane>
            <TabPane tab="页面停留" itemKey="dwell">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsDwellTab />
              </Suspense>
            </TabPane>
            <TabPane tab="功能使用" itemKey="feature">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsFeatureTab />
              </Suspense>
            </TabPane>
            <TabPane tab="会话" itemKey="sessions">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsSessionsTab />
              </Suspense>
            </TabPane>
            <TabPane tab="漏斗" itemKey="funnel">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsFunnelTab />
              </Suspense>
            </TabPane>
            <TabPane tab="留存" itemKey="retention">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsRetentionTab />
              </Suspense>
            </TabPane>
            <TabPane tab="路径" itemKey="path">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsPathTab />
              </Suspense>
            </TabPane>
            <TabPane tab="用户分析" itemKey="users">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsUsersTab />
              </Suspense>
            </TabPane>
            <TabPane tab="点击分布" itemKey="heatmap">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsHeatmapTab />
              </Suspense>
            </TabPane>
            <TabPane tab="获客归因" itemKey="acquisition">
              <Suspense fallback={<PageLoading inline />}>
                <AnalyticsAcquisitionTab />
              </Suspense>
            </TabPane>
          </Tabs>
        </BehaviorScopeProvider>
      </BehaviorDaysProvider>
    </div>
  );
}
