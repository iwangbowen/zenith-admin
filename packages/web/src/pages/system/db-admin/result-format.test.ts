import { describe, expect, it } from 'vitest';
import type { DbAdminQueryResult } from '@zenith/shared/ops';
import { describeResultScope, rowsToJson } from './result-format';

it('copies JSON and numeric tokens without converting precise digits to JS numbers', () => {
  const text = rowsToJson(
    [{ doc: '{"id":9007199254740993}', amount: '-12.340000', note: '9007199254740993' }],
    [
      { name: 'doc', dataType: 'jsonb' },
      { name: 'amount', dataType: 'numeric' },
      { name: 'note', dataType: 'text' },
    ],
  );
  expect(text).toContain('"doc": {"id":9007199254740993}');
  expect(text).toContain('"amount": -12.340000');
  expect(text).toContain('"note": "9007199254740993"');
  expect(() => JSON.parse(text)).not.toThrow();
});

function makeResult(overrides: Partial<DbAdminQueryResult> = {}): DbAdminQueryResult {
  return {
    columns: [],
    rows: [],
    rowCount: 0,
    durationMs: 1,
    truncated: false,
    paginated: false,
    total: null,
    page: null,
    pageSize: null,
    ...overrides,
  };
}

describe('describeResultScope', () => {
  it('无结果返回 null', () => {
    expect(describeResultScope(null)).toBeNull();
  });

  it('分页结果列出当前页行数与全部结果总数', () => {
    const result = makeResult({
      rows: [{ id: 1 }, { id: 2 }],
      rowCount: 2,
      paginated: true,
      total: 250,
      page: 2,
      pageSize: 100,
    });
    expect(describeResultScope(result)).toEqual({
      currentPageLabel: '当前页 2 / 3：2 行',
      allResultsLabel: '全部结果：共 250 行',
      truncatedLabel: '未截断',
      exportScopeLabel: '导出范围：全部结果',
      exportScopeNote: '基于上次成功执行的 SQL 重新执行，不受当前页限制',
    });
  });

  it('非分页截断结果标出当前仅显示行数与导出重新执行', () => {
    const result = makeResult({
      rows: [{ id: 1 }, { id: 2 }],
      rowCount: 5001,
      truncated: true,
    });
    const scope = describeResultScope(result);
    expect(scope).toMatchObject({
      currentPageLabel: '当前结果：2 行',
      allResultsLabel: `全部结果：${(5001).toLocaleString()} 行（当前仅显示前 2 行）`,
      truncatedLabel: '已截断',
      exportScopeLabel: '导出范围：全部结果',
    });
    expect(scope?.exportScopeNote).toContain('不受当前截断限制');
  });

  it('非分页未截断结果同时给出当前结果与全部结果', () => {
    const result = makeResult({ rows: [{ id: 1 }], rowCount: 1 });
    expect(describeResultScope(result)).toMatchObject({
      currentPageLabel: '当前结果：1 行',
      allResultsLabel: '全部结果：1 行',
      truncatedLabel: '未截断',
    });
  });
});
