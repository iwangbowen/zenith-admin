// 门面：实现已拆分至同目录 ingest.ts / reports.ts / behavior.ts / path-analysis.ts / perf-events.ts，此处仅再导出以保持既有导入路径不变。
export { batchInsertEvents, resolveDistinctId, type IngestReqCtx } from './ingest';
export {
  dateAxis,
  getActiveAdminUserCount,
  getFeatureStats,
  getOverview,
  getPageStats,
  getScopeOptions,
  getTrends,
  type OverviewRangeInput,
  type TrendsInput,
} from './reports';
export {
  getHeatmapData,
  getHeatmapPageList,
  getSessionTimeline,
  getUserStats,
  getUserTimeline,
  listSessions,
  type HeatmapQuery,
} from './behavior';
export { getPathAnalysis } from './path-analysis';
export {
  cleanAnalyticsEvents,
  countEventsForExport,
  getEventDetail,
  getPerfStats,
  getRealtime,
  listAnalyticsEvents,
  listEventsForExport,
  perfGroupLabel,
  type EventListFilter,
  type EventListQuery,
} from './perf-events';
