import { describe, expect, it } from 'vitest';
import { isAnalyticsTestEvent } from './test-traffic';

describe('isAnalyticsTestEvent', () => {
  it('recognizes the documented test markers', () => {
    expect(isAnalyticsTestEvent({ test: true })).toBe(true);
    expect(isAnalyticsTestEvent({ isTest: true })).toBe(true);
    expect(isAnalyticsTestEvent({ $test: true })).toBe(true);
    expect(isAnalyticsTestEvent({ traffic: 'test' })).toBe(true);
  });

  it('does not treat arbitrary truthy values as test traffic', () => {
    expect(isAnalyticsTestEvent(null)).toBe(false);
    expect(isAnalyticsTestEvent({})).toBe(false);
    expect(isAnalyticsTestEvent({ test: 'true' })).toBe(false);
    expect(isAnalyticsTestEvent({ traffic: 'production' })).toBe(false);
  });
});
