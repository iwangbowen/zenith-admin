import { describe, expect, it } from 'vitest';
import { clampSliderOffset, sliderOffsetFromDelta, stepSliderOffset } from './slider-utils';

describe('slider captcha math', () => {
  it('clamps offset to the valid logical range', () => {
    expect(clampSliderOffset(10, 320, 44)).toBe(10);
    expect(clampSliderOffset(-3, 320, 44)).toBe(0);
    expect(clampSliderOffset(999, 320, 44)).toBe(276);
    expect(clampSliderOffset(Number.NaN, 320, 44)).toBe(0);
  });

  it('scales pointer delta from rendered width to logical canvas width', () => {
    expect(sliderOffsetFromDelta(20, 50, 320, 44, 320)).toBe(70);
    expect(sliderOffsetFromDelta(20, 50, 320, 44, 160)).toBe(120);
    expect(sliderOffsetFromDelta(270, 100, 320, 44, 320)).toBe(276);
  });

  it('steps keyboard offset with clamping', () => {
    expect(stepSliderOffset(10, 1, 320, 44)).toBe(14);
    expect(stepSliderOffset(4, -1, 320, 44)).toBe(0);
    expect(stepSliderOffset(274, 1, 320, 44)).toBe(276);
  });
});
