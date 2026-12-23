import { describe, expect, it } from 'vitest';
import { runReportData } from './report-dataset-execution.service';

/**
 * F-01：空结果曾把 columns/fields 一起丢掉，前端表头与字段映射依赖它们。
 * 这里直接走静态数据集路径，验证声明字段/计算字段回退且不影响非空结果。
 */
describe('runReportData empty-result field metadata', () => {
  const fields = [
    { name: 'name', label: '部门', type: 'string' as const },
    { name: 'value', label: '人数', type: 'number' as const },
  ];
  const computed = [{ name: 'doubleValue', label: '双倍人数', expression: 'value * 2', type: 'number' as const }];

  it('keeps declared and computed columns/fields when rows are empty', async () => {
    const result = await runReportData('static', {}, { columns: [], data: [] }, {}, 100, fields, computed);

    expect(result.rows).toEqual([]);
    expect(result.columns).toEqual(['name', 'value', 'doubleValue']);
    expect(result.fields.map((field) => field.name)).toEqual(['name', 'value', 'doubleValue']);
    expect(result.fields[0]).toMatchObject({ label: '部门', source: 'declared' });
    expect(result.fields[2]).toMatchObject({ label: '双倍人数', source: 'computed' });
  });

  it('leaves non-empty result columns untouched (only adds computed columns)', async () => {
    const result = await runReportData(
      'static',
      {},
      { columns: ['name'], data: [{ name: 'x' }] },
      {},
      100,
      fields,
      computed,
    );

    expect(result.columns).toEqual(['name', 'doubleValue']);
    expect(result.fields.map((field) => field.name)).toEqual(['name', 'doubleValue']);
  });
});
