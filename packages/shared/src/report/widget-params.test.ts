import { describe, expect, it } from 'vitest';
import type { ReportFilter, ReportWidget } from './contracts/dashboards';
import type { ReportDatasetParam } from './contracts/_common';
import { findIncompatibleWidgetParamBindings, isParamBindingCompatible } from './widget-params';

const filter = (type: ReportFilter['type'], id = 'f1'): ReportFilter => ({ id, label: id, type }) as ReportFilter;
const widget = (patch: Partial<ReportWidget>): ReportWidget => ({
  i: 'w1',
  type: 'bar',
  datasetId: 9,
  title: '图',
  options: {},
  ...patch,
});
const paramsOf = (type: ReportDatasetParam['type']): readonly ReportDatasetParam[] => [
  { name: 'days', label: '天数', type },
];

describe('param binding compatibility matrix', () => {
  it('rejects array-valued filters for scalar params', () => {
    for (const t of ['daterange', 'numberRange', 'multiSelect'] as const) {
      expect(isParamBindingCompatible(t, 'number')).toBe(false);
      expect(isParamBindingCompatible(t, 'string')).toBe(false);
    }
  });
  it('allows scalar filters matching the param type family', () => {
    expect(isParamBindingCompatible('select', 'string')).toBe(true);
    expect(isParamBindingCompatible('select', 'number')).toBe(true);
    expect(isParamBindingCompatible('input', 'number')).toBe(true);
    expect(isParamBindingCompatible('date', 'date')).toBe(true);
    expect(isParamBindingCompatible('date', 'number')).toBe(false);
  });
  it('allows select/input to bind boolean params (true/false options or text)', () => {
    expect(isParamBindingCompatible('select', 'boolean')).toBe(true);
    expect(isParamBindingCompatible('input', 'boolean')).toBe(true);
    expect(isParamBindingCompatible('input', 'date')).toBe(true);
  });
  it('explains date-filter incompatibility without claiming an array value', () => {
    const issues = findIncompatibleWidgetParamBindings(
      [widget({ paramBindings: [{ filterId: 'f1', param: 'days' }] })],
      [filter('date')],
      new Map([[9, paramsOf('number')]]),
    );
    expect(issues[0]).toContain('日期筛选器');
    expect(issues[0]).not.toContain('数组');
  });
  it('does not reject metric-widget bindings whose filter exists (dataset params are unknown here)', () => {
    const issues = findIncompatibleWidgetParamBindings(
      [widget({ datasetId: undefined, metricId: 3, type: 'kpi', paramBindings: [{ filterId: 'f1', param: 'days' }] })],
      [filter('numberRange')],
      new Map(),
    );
    expect(issues).toEqual([]);
  });
  it('validates metric-widget bindings against the metric dataset params when provided', () => {
    const issues = findIncompatibleWidgetParamBindings(
      [widget({ datasetId: undefined, metricId: 3, type: 'kpi', paramBindings: [{ filterId: 'f1', param: 'ghost' }] })],
      [filter('select')],
      new Map(),
      new Map([[3, paramsOf('number')]]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('指标 #3 的数据集');
    expect(issues[0]).toContain('未在');
  });
  it('flags numberRange bound to a scalar number param with a readable message', () => {
    const issues = findIncompatibleWidgetParamBindings(
      [widget({ paramBindings: [{ filterId: 'f1', param: 'days' }] })],
      [filter('numberRange')],
      new Map([[9, paramsOf('number')]]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('天数');
  });
  it('flags missing filter and undeclared param, passes a valid binding', () => {
    const missingFilter = findIncompatibleWidgetParamBindings(
      [widget({ paramBindings: [{ filterId: 'nope', param: 'days' }] })],
      [filter('select')],
      new Map([[9, paramsOf('number')]]),
    );
    expect(missingFilter[0]).toContain('不存在');
    const missingParam = findIncompatibleWidgetParamBindings(
      [widget({ paramBindings: [{ filterId: 'f1', param: 'ghost' }] })],
      [filter('select')],
      new Map([[9, paramsOf('number')]]),
    );
    expect(missingParam[0]).toContain('未在数据集');
    const ok = findIncompatibleWidgetParamBindings(
      [widget({ paramBindings: [{ filterId: 'f1', param: 'days' }] })],
      [filter('select')],
      new Map([[9, paramsOf('number')]]),
    );
    expect(ok).toEqual([]);
  });
});
