/**
 * 分析读取范围：租户可见性 + 默认排除测试流量。
 *
 * 接入诊断 / 事件调试 / 原始明细需要看到测试流量，这些入口直接使用 `tenantScope`；
 * 概览、趋势、漏斗、留存等分析报表统一走这里，避免测试事件污染业务指标。
 */
import { eq, type SQL } from 'drizzle-orm';
import { analyticsSessions, userEvents } from '../../db/schema';
import { tenantScope } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';

export interface AnalyticsScope {
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

export function analyticsEventScopeFilters(scope: AnalyticsScope): Array<SQL | undefined> {
  return [
    scope.siteId ? eq(userEvents.siteId, scope.siteId) : undefined,
    scope.appId ? eq(userEvents.appId, scope.appId) : undefined,
    scope.environment ? eq(userEvents.environment, scope.environment) : undefined,
  ];
}

export function analyticsSessionScopeFilters(scope: AnalyticsScope): Array<SQL | undefined> {
  return [
    scope.siteId ? eq(analyticsSessions.siteId, scope.siteId) : undefined,
    scope.appId ? eq(analyticsSessions.appId, scope.appId) : undefined,
    scope.environment ? eq(analyticsSessions.environment, scope.environment) : undefined,
  ];
}

export function analyticsEventScope(): SQL | undefined {
  return buildWhere(tenantScope(userEvents), eq(userEvents.isTest, false));
}

export function analyticsSessionScope(): SQL | undefined {
  return buildWhere(tenantScope(analyticsSessions), eq(analyticsSessions.isTest, false));
}
