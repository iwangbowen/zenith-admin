import { describe, expect, it } from 'vitest';
import { analyticsPerfQuery } from '@zenith/shared/analytics';
import { perfGroupLabel } from './analytics.service';

describe('perf stats contract', () => {
  it('defaults to LCP grouped by route', () => {
    const parsed = analyticsPerfQuery.parse({ days: 7 });
    expect(parsed.metric).toBe('LCP');
    expect(parsed.groupBy).toBe('route');
  });

  it('renders stable labels for non-route dimensions', () => {
    expect(perfGroupLabel('device', 'mobile')).toBe('移动端');
    expect(perfGroupLabel('environment', 'staging')).toBe('预发环境');
    expect(perfGroupLabel('version', 'unknown')).toBe('未知版本');
    expect(perfGroupLabel('route', '/dashboard')).toBe('/dashboard');
  });
});
