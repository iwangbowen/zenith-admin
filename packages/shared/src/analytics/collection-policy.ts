import type { AnalyticsPublicConfig } from './contracts/analytics-events';
import type { UserBehaviorEventType } from './constants';

type CollectionSwitch = 'trackPageviews' | 'trackClicks' | 'trackPerformance' | 'trackApi';

const eventSwitch: Partial<Record<UserBehaviorEventType, CollectionSwitch>> = {
  page_view: 'trackPageviews',
  page_leave: 'trackPageviews',
  feature_use: 'trackClicks',
  area_click: 'trackClicks',
  perf: 'trackPerformance',
  api_request: 'trackApi',
};

export function allowsAnalyticsCollection(
  policy: Pick<AnalyticsPublicConfig, 'enabled' | 'respectDnt'>,
  dnt: boolean,
): boolean {
  return policy.enabled && !(policy.respectDnt && dnt);
}

export function allowsAnalyticsEvent(
  policy: Pick<AnalyticsPublicConfig, CollectionSwitch | 'blacklistPaths'>,
  event: { eventType: UserBehaviorEventType; pagePath: string },
): boolean {
  const key = eventSwitch[event.eventType];
  return (!key || policy[key]) && !policy.blacklistPaths.some((path) => path && event.pagePath.startsWith(path));
}

/** URL 参数、片段和用户凭证不属于埋点数据。 */
export function stripAnalyticsUrl(value: string): string {
  const path = value.split(/[?#]/, 1)[0];
  return path.replace(/^(https?:\/\/|\/\/)[^/@]+@/i, '$1');
}

export function redactAnalyticsText(value: string): string {
  return value
    .replace(/https?:\/\/[^\s"'<>()[\]]+|\/[^\s"'<>()[\]]*[?#][^\s"'<>()[\]]*/gi, (url) => {
      const path = stripAnalyticsUrl(url);
      return path !== url ? path + (url.match(/:\d+:\d+$/)?.[0] ?? '') : path;
    })
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '***')
    .replace(/(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dXx]|\d{15})(?!\d)/g, '***');
}
