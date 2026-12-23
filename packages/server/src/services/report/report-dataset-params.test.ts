import { describe, expect, it } from 'vitest';
import { resolveDatasetParams } from './report-dataset-params';
import type { ReportDatasetParam } from '@zenith/shared/report';

const def = (patch: Partial<ReportDatasetParam>): ReportDatasetParam => ({
  name: 'p',
  label: '参数',
  type: 'string',
  ...patch,
});

describe('resolveDatasetParams strict typing', () => {
  it('rejects wrong-typed values instead of silently coercing to empty results', () => {
    expect(resolveDatasetParams([def({ type: 'string' })], { p: 12345 })).toEqual({ p: '12345' });
    expect(() => resolveDatasetParams([def({ type: 'string' })], { p: { a: 1 } })).toThrow(/期望 string/);
    expect(() => resolveDatasetParams([def({ type: 'string' })], { p: ['a', 'b'] })).toThrow(/收到 array/);
    expect(() => resolveDatasetParams([def({ type: 'number' })], { p: [20, 30] })).toThrow(/期望 number/);
    expect(() => resolveDatasetParams([def({ type: 'number' })], { p: 'abc' })).toThrow(/期望 number/);
    expect(() => resolveDatasetParams([def({ type: 'boolean' })], { p: 1 })).toThrow(/期望 boolean/);
    expect(resolveDatasetParams([def({ type: 'boolean' })], { p: true })).toEqual({ p: true });
  });
  it('accepts lossless forms: numeric string for number, finite number for string', () => {
    expect(resolveDatasetParams([def({ type: 'number' })], { p: '42' })).toEqual({ p: 42 });
    expect(resolveDatasetParams([def({ type: 'number' })], { p: '1e3' })).toEqual({ p: 1000 });
    expect(resolveDatasetParams([def({ type: 'string' })], { p: 42 })).toEqual({ p: '42' });
    expect(resolveDatasetParams([def({ type: 'boolean' })], { p: 'false' })).toEqual({ p: false });
    expect(() => resolveDatasetParams([def({ type: 'number' })], { p: '0x10' })).toThrow(/期望 number/);
  });
  it('preserves empty-string sentinel for string params and defaults', () => {
    expect(resolveDatasetParams([def({ type: 'string', defaultValue: '' })], {})).toEqual({ p: '' });
    expect(resolveDatasetParams([def({ type: 'string', defaultValue: '' })], { p: 'x' })).toEqual({ p: 'x' });
    expect(resolveDatasetParams([def({ type: 'string' })], { p: '' })).toEqual({ p: null });
    expect(resolveDatasetParams([def({ type: 'date' })], { p: '' })).toEqual({ p: null });
    expect(resolveDatasetParams([def({ type: 'number' })], { p: '' })).toEqual({ p: null });
    expect(resolveDatasetParams([def({ type: 'boolean' })], { p: '' })).toEqual({ p: null });
    expect(resolveDatasetParams([def({ type: 'number', defaultValue: 30 })], {})).toEqual({ p: 30 });
    expect(resolveDatasetParams([def({ type: 'number', defaultValue: '30' })], {})).toEqual({ p: 30 });
  });
  it('still enforces required and undeclared params', () => {
    expect(() => resolveDatasetParams([def({ type: 'number', required: true })], {})).toThrow(/缺少必填参数/);
    expect(() => resolveDatasetParams([def({})], { nope: 1 })).toThrow(/未声明的运行参数/);
  });
});
