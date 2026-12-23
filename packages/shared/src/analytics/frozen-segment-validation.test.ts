import { describe, expect, it } from 'vitest';
import { createFrozenSegmentSchema } from './validation';

const funnelContext = {
  type: 'funnel' as const,
  days: 30,
  steps: [
    { label: '浏览', eventName: '$pageview' },
    { label: '离开', eventName: '$pageleave' },
  ],
  conversionWindowHours: 72,
  comparison: { type: 'none' as const },
  stepIndex: 1,
  outcome: 'converted' as const,
};

describe('createFrozenSegmentSchema', () => {
  it('accepts a funnel drop-off context from the overall series', () => {
    expect(
      createFrozenSegmentSchema.safeParse({ name: '流失人群', sourceType: 'funnel', context: funnelContext }).success,
    ).toBe(true);
  });

  it('rejects mismatched source types and comparison series', () => {
    expect(
      createFrozenSegmentSchema.safeParse({ name: '错误来源', sourceType: 'retention', context: funnelContext })
        .success,
    ).toBe(false);
    expect(
      createFrozenSegmentSchema.safeParse({
        name: '对比人群',
        sourceType: 'funnel',
        context: { ...funnelContext, comparison: { type: 'dimension', dimension: 'device' } },
      }).success,
    ).toBe(false);
  });
});
