import { describe, expect, it } from 'vitest';
import { alertEventsDrillUrl } from './alert-drilldown';

function paramsOf(url: string): URLSearchParams {
  return new URL(url, 'http://localhost').searchParams;
}

describe('alertEventsDrillUrl', () => {
  it('当前状态指标不带滚动时间窗口', () => {
    const params = paramsOf(alertEventsDrillUrl({ status: 'firing', level: 'critical' }));
    expect(params.get('status')).toBe('firing');
    expect(params.get('level')).toBe('critical');
    expect(params.get('startTime')).toBeNull();
    expect(params.get('endTime')).toBeNull();
  });

  it.each([
    ['24h', '2026-12-04 12:00:00'],
    ['7d', '2026-11-28 12:00:00'],
    ['30d', '2026-11-05 12:00:00'],
  ] as const)('窗口指标带上 %s 的滚动区间', (range, startTime) => {
    const params = paramsOf(alertEventsDrillUrl(
      { notifyStatus: 'failed' },
      range,
      new Date('2026-12-05T12:00:00'),
    ));
    expect(params.get('notifyStatus')).toBe('failed');
    expect(params.get('startTime')).toBe(startTime);
    expect(params.get('endTime')).toBe('2026-12-05 12:00:00');
  });
});
