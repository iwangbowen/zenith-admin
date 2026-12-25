import { upgradeWebSocket } from '@hono/node-server';
import { licensingContract } from '@zenith/shared/licensing';
import { settingsContract } from '@zenith/shared/settings';
import {
  cacheContract,
  dataMaskContract,
  dictContract,
  exceptionLogContract,
  apiAccessLogContract,
  healthContract,
  jobMonitorContract,
  ipAccessLogContract,
  monitorAlertContract,
  monitorContract,
  observabilityContract,
  sqlMonitorContract,
  operationLogContract,
  rateLimitContract,
  regionContract,
  tagContract,
  traceContract,
  userFeedbackContract,
  globalSearchContract,
  entityRelationsContract,
  entityTimelineContract,
  entityWatchContract,
  numberingRuleContract,
  numberingDefaultContract,
  numberingAllocationContract,
  commandContract,
} from '@zenith/shared/platform';
import {
  decisionFlowContract,
  decisionTableContract,
  ruleExecutionContract,
  ruleListContract,
  ruleScorecardContract,
} from '@zenith/shared/rules';
import { defineRouteDomain } from '../_kit';
import cacheRoutes from './cache';
import commandsRoutes from './commands';
import dataMaskRoutes from './data-mask';
import dictsRoutes from './dicts';
import exceptionLogsRoutes from './exception-logs';
import apiAccessLogsRoutes from './api-access-logs';
import healthRoutes from './health';
import jobMonitorRoutes from './job-monitor';
import ipAccessLogsRoutes from './ip-access-logs';
import ipAccessRoutes from './ip-access';
import { ipAccessContract } from '@zenith/shared/platform';
import monitorAlertsRoutes from './monitor-alerts';
import monitorRoutes from './monitor';
import observabilityRoutes from './observability';
import sqlMonitorRoutes from './sql-monitor';
import operationLogsRoutes from './operation-logs';
import rateLimitRoutes from './rate-limit';
import regionsRoutes from './regions';
import rulesExecutionsRoutes from './rules-executions';
import rulesFlowsRoutes from './rules-flows';
import rulesListsRoutes from './rules-lists';
import rulesScorecardsRoutes from './rules-scorecards';
import rulesRoutes from './rules';
import settingsRoutes from './settings';
import licensingRoutes from './licensing';
import tagsRoutes from './tags';
import traceRoutes from './trace';
import userFeedbacksRoutes from './user-feedbacks';
import globalSearchRoutes from './global-search';
import entityRelationsRoutes from './entity-relations';
import entityTimelineRoutes from './entity-timeline';
import entityWatchesRoutes from './entity-watches';
import { numberingRulesRouter, numberingDefaultsRouter, numberingAllocationsRouter } from './numbering';
import { createWsRoute } from './ws';

export default defineRouteDomain({
  name: 'platform',
  licensing: { core: '平台配置、监控、审计与授权管理是基础能力；授权子功能在挂载上单独声明' },
  mounts: () => [
    [commandContract.basePath, commandsRoutes],
    [dictContract.basePath, dictsRoutes],
    [numberingRuleContract.basePath, numberingRulesRouter],
    [numberingDefaultContract.basePath, numberingDefaultsRouter],
    [numberingAllocationContract.basePath, numberingAllocationsRouter],
    [monitorContract.basePath, monitorRoutes],
    [observabilityContract.basePath, observabilityRoutes],
    [sqlMonitorContract.basePath, sqlMonitorRoutes],
    [monitorAlertContract.basePath, monitorAlertsRoutes],
    [operationLogContract.basePath, operationLogsRoutes],
    [ipAccessLogContract.basePath, ipAccessLogsRoutes],
    [ipAccessContract.basePath, ipAccessRoutes],
    // 运行时设置：模块级 License 门控在路由内按注册表逐模块施加，挂载点不整体打 feature 标
    [settingsContract.basePath, settingsRoutes],
    // License 管理面永不打 feature 标（受限模式下也必须可达，否则无法自救）
    [licensingContract.basePath, licensingRoutes],
    [userFeedbackContract.basePath, userFeedbacksRoutes],
    [globalSearchContract.basePath, globalSearchRoutes],
    [entityRelationsContract.basePath, entityRelationsRoutes],
    [entityTimelineContract.basePath, entityTimelineRoutes],
    [entityWatchContract.basePath, entityWatchesRoutes],
    [dataMaskContract.basePath, dataMaskRoutes],
    [regionContract.basePath, regionsRoutes],
    [cacheContract.basePath, cacheRoutes],
    [decisionTableContract.basePath, rulesRoutes, { feature: 'rules' }],
    [decisionFlowContract.basePath, rulesFlowsRoutes, { feature: 'rules' }],
    [ruleExecutionContract.basePath, rulesExecutionsRoutes, { feature: 'rules' }],
    [ruleListContract.basePath, rulesListsRoutes, { feature: 'rules' }],
    [ruleScorecardContract.basePath, rulesScorecardsRoutes, { feature: 'rules' }],
    [tagContract.basePath, tagsRoutes],
    [traceContract.basePath, traceRoutes],
    [exceptionLogContract.basePath, exceptionLogsRoutes],
    [apiAccessLogContract.basePath, apiAccessLogsRoutes],
    [rateLimitContract.basePath, rateLimitRoutes],
    ['/api/ws', createWsRoute(upgradeWebSocket)],
    [healthContract.basePath, healthRoutes],
    [jobMonitorContract.basePath, jobMonitorRoutes],
  ],
});
