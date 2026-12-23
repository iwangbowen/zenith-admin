import { describe, expect, it } from 'vitest';
import { analyticsMetricDefinitionSchema } from './validation';

describe('analytics metric definition', () => {
  it('requires an event for count metrics', () => {
    expect(analyticsMetricDefinitionSchema.safeParse({ key: 'pv', name: 'PV', metricType: 'count' }).success).toBe(
      false,
    );
    expect(
      analyticsMetricDefinitionSchema.safeParse({ key: 'pv', name: 'PV', metricType: 'count', eventName: '$pageview' })
        .success,
    ).toBe(true);
  });

  it('requires a numeric property for sum and avg', () => {
    expect(
      analyticsMetricDefinitionSchema.safeParse({ key: 'amount', name: '金额', metricType: 'sum', eventName: 'pay' })
        .success,
    ).toBe(false);
    expect(
      analyticsMetricDefinitionSchema.safeParse({
        key: 'amount',
        name: '金额',
        metricType: 'sum',
        eventName: 'pay',
        propertyKey: 'amount',
      }).success,
    ).toBe(true);
  });

  it('requires both sides for ratio and rejects legacy camel keys', () => {
    expect(
      analyticsMetricDefinitionSchema.safeParse({
        key: 'cv',
        name: '转化率',
        metricType: 'ratio',
        numeratorEventName: 'pay',
      }).success,
    ).toBe(false);
    expect(
      analyticsMetricDefinitionSchema.safeParse({
        key: 'cv',
        name: '转化率',
        metricType: 'ratio',
        numeratorEventName: 'pay',
        denominatorEventName: 'visit',
      }).success,
    ).toBe(true);
    expect(
      analyticsMetricDefinitionSchema.safeParse({ key: 'Bad-Key', name: '错误', metricType: 'count', eventName: 'x' })
        .success,
    ).toBe(false);
  });
});
