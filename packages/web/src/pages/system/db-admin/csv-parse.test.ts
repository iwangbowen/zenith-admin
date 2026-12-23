import { describe, expect, it } from 'vitest';
import {
  buildImportRows,
  canSubmitImportPreview,
  convertImportValue,
  importPreviewText,
  isDuplicateImportError,
  isImportPreviewPassed,
  parseCsv,
  parseJsonRows,
  planImportExecution,
  RawJsonNumber,
  SKIP_IMPORT_COLUMN,
  stringifyJsonLossless,
  summarizeImportPreview,
  SYNC_IMPORT_MAX_ROWS,
  type ImportPreviewResult,
} from './csv-parse';

const columns = [
  { name: 'id', dataType: 'bigint' },
  { name: 'amount', dataType: 'numeric(30,4)' },
  { name: 'note', dataType: 'text' },
  { name: 'payload', dataType: 'jsonb' },
  { name: 'active', dataType: 'boolean' },
  { name: 'tags', dataType: 'bigint[]' },
];

describe('csv-parse CSV 解析与精度', () => {
  it('支持引号、转义双引号、字段内逗号和换行，忽略 BOM 与空行', () => {
    const parsed = parseCsv('\uFEFFa,b\r\n1,"x ""y"""\r\n\r\n2,"line1\nline2"\r\n');
    expect(parsed.headers).toEqual(['a', 'b']);
    expect(parsed.rows).toEqual([
      { a: '1', b: 'x "y"' },
      { a: '2', b: 'line1\nline2' },
    ]);
  });

  it('显式空字段保留为空串，短行缺失字段视为省略而不写入键', () => {
    const parsed = parseCsv('a,b,c\n1,,\n2,""\n3,only\n4,last,""\n');
    expect(parsed.rows[0]).toEqual({ a: '1', b: '', c: '' });
    expect(parsed.rows[1]).toEqual({ a: '2', b: '' });
    expect(parsed.rows[2]).toEqual({ a: '3', b: 'only' });
    expect(Object.hasOwn(parsed.rows[2], 'c')).toBe(false);
    expect(parsed.rows[3]).toEqual({ a: '4', b: 'last', c: '' });
  });

  it('数字保持原始字符串，不经过 JS Number', () => {
    const parsed = parseCsv('id,amount\n900719925474099312345,12345678901234567890.5000\n');
    const payload = buildImportRows(parsed.rows, { id: 'id', amount: 'amount' }, columns);
    expect(payload).toEqual([{ id: '900719925474099312345', amount: '12345678901234567890.5000' }]);
  });

  it('空串与省略生成不同载荷：显式空串保留，省略键不产生目标字段', () => {
    const parsed = parseCsv('note,amount\n,\n" ",\n');
    const payload = buildImportRows(parsed.rows, { note: 'note', amount: 'amount' }, columns);
    expect(payload[0]).toEqual({ note: '', amount: '' });
    expect(payload[1]).toEqual({ note: ' ', amount: '' });
  });

  it('未闭合引号报错', () => {
    expect(() => parseCsv('a,b\n1,"broken')).toThrow(/未闭合/);
  });

  it('显式可回导模式区分 NULL / 空串并保留文本 NULL 与精确负小数，普通模式仍不区分', () => {
    const text = 'a,b,c\n1,"",\n2,,NULL\n3,-12.3400,=1+1\n';
    const standard = parseCsv(text);
    expect(standard.rows[0]).toEqual({ a: '1', b: '', c: '' });
    expect(standard.rows[1]).toEqual({ a: '2', b: '', c: 'NULL' });
    expect(standard.rows[2]).toEqual({ a: '3', b: '-12.3400', c: '=1+1' });

    const roundtrip = parseCsv(text, 'reimport');
    expect(roundtrip.rows[0]).toEqual({ a: '1', b: '', c: null });
    expect(roundtrip.rows[1]).toEqual({ a: '2', b: null, c: 'NULL' });
    expect(roundtrip.rows[2]).toEqual({ a: '3', b: '-12.3400', c: '=1+1' });

    const payload = buildImportRows(roundtrip.rows, { a: 'id', b: 'amount', c: 'note' }, columns);
    expect(payload).toEqual([
      { id: '1', amount: '', note: null },
      { id: '2', amount: null, note: 'NULL' },
      { id: '3', amount: '-12.3400', note: '=1+1' },
    ]);
  });
});

describe('csv-parse JSON 无损解析', () => {
  it('保留 bigint / numeric 原始字面量与嵌套 JSON 精度', () => {
    const parsed = parseJsonRows(`[
      {"id": 900719925474099312345, "amount": 123.4500, "payload": {"n": 12345678901234567890, "arr": [0.10, 1e+30], "ok": true, "none": null}}
    ]`);
    const id = parsed.rows[0]!.id;
    expect(id).toBeInstanceOf(RawJsonNumber);
    expect((id as RawJsonNumber).raw).toBe('900719925474099312345');

    const payloadRows = buildImportRows(parsed.rows, { id: 'id', amount: 'amount', payload: 'payload' }, columns);
    expect(payloadRows).toEqual([
      {
        id: '900719925474099312345',
        amount: '123.4500',
        payload: '{"n":12345678901234567890,"arr":[0.10,1e+30],"ok":true,"none":null}',
      },
    ]);
  });

  it('接受 { list: [...] } 并汇总所有出现过的表头', () => {
    const parsed = parseJsonRows('{"list":[{"a":1,"b":"x"},{"b":"y","c":true}]}');
    expect(parsed.headers).toEqual(['a', 'b', 'c']);
    expect(parsed.rows).toHaveLength(2);
  });

  it('区分缺失字段、空串与 JSON null', () => {
    const parsed = parseJsonRows('[{"note":""},{"note":null},{}]');
    const payload = buildImportRows(parsed.rows, { note: 'note' }, columns);
    expect(payload[0]).toEqual({ note: '' });
    expect(payload[1]).toEqual({ note: null });
    expect(Object.hasOwn(payload[2]!, 'note')).toBe(false);
  });

  it('嵌套数组映射到 PG 数组 / JSON / 文本列', () => {
    const parsed = parseJsonRows('[{"tags":[1,9007199254740993],"payload":[{"n":1.50}]}]');
    const payload = buildImportRows(parsed.rows, { tags: 'tags', payload: 'payload' }, columns);
    expect(payload[0]!.tags).toBe('{"1","9007199254740993"}');
    expect(payload[0]!.payload).toBe('[{"n":1.50}]');
  });

  it('非法 JSON / 非对象数组结构报错', () => {
    expect(() => parseJsonRows('{"a":1')).toThrow(/JSON/);
    expect(() => parseJsonRows('{"a":1}')).toThrow(/对象数组/);
  });
});

describe('csv-parse 值转换与导入计划', () => {
  it('字符串保持精度并区分类型', () => {
    expect(convertImportValue('9007199254740993', 'bigint')).toBe('9007199254740993');
    expect(convertImportValue(' 123.4500 ', 'numeric(30,4)')).toBe('123.4500');
    expect(convertImportValue(' text ', 'text')).toBe(' text ');
    expect(convertImportValue('YES', 'boolean')).toBe(true);
    expect(convertImportValue('0', 'boolean')).toBe(false);
    expect(convertImportValue('{"n":9007199254740993}', 'jsonb')).toBe('{"n":9007199254740993}');
    expect(convertImportValue(new RawJsonNumber('1.500'), 'numeric')).toBe('1.500');
  });

  it('跳过未映射的源列，保留未提供预览文案', () => {
    const payload = buildImportRows(
      [{ a: '1', b: 'ignored' }, { a: undefined }],
      { a: 'id', b: SKIP_IMPORT_COLUMN },
      columns,
    );
    expect(payload).toEqual([{ id: '1' }, {}]);
    expect(importPreviewText(undefined)).toBe('（省略）');
    expect(importPreviewText(null)).toBe('NULL');
    expect(importPreviewText('')).toBe('（空串）');
    expect(importPreviewText(new RawJsonNumber('1.50'))).toBe('1.50');
    expect(stringifyJsonLossless({ a: new RawJsonNumber('1.50') })).toBe('{"a":1.50}');
  });

  it('超过上限或跳过重复策略走异步，其余走同步', () => {
    expect(planImportExecution(10, 'error')).toBe('sync');
    expect(planImportExecution(SYNC_IMPORT_MAX_ROWS, 'error')).toBe('sync');
    expect(planImportExecution(SYNC_IMPORT_MAX_ROWS + 1, 'error')).toBe('async');
    expect(planImportExecution(1, 'skip')).toBe('async');
  });

  it('只有预检完整通过且总数一致时允许严格提交', () => {
    const passed: ImportPreviewResult = { total: 3, valid: 3, errors: [], truncated: false };
    expect(isImportPreviewPassed(passed, 3)).toBe(true);
    expect(isImportPreviewPassed({ ...passed, valid: 2, errors: [{ row: 2, column: 'id', message: 'bad' }] }, 3)).toBe(
      false,
    );
    expect(isImportPreviewPassed({ ...passed, truncated: true }, 3)).toBe(false);
    expect(isImportPreviewPassed(passed, 4)).toBe(false);
    expect(isImportPreviewPassed(null, 3)).toBe(false);
    expect(isImportPreviewPassed({ ...passed, total: 0, valid: 0 }, 0)).toBe(false);
  });

  it('跳过重复策略允许仅重复键错误，其他错误 / 截断 / 总行数不符仍阻止提交', () => {
    const duplicate = { row: 2, column: 'id', message: '唯一键（id）与已有数据重复' };
    const duplicateWithin = { row: 3, column: 'id', message: '唯一键（id）与第 1 行重复' };
    const invalidType = { row: 2, column: 'amount', message: '字段 amount 的值无效' };
    const passed: ImportPreviewResult = { total: 3, valid: 3, errors: [], truncated: false };
    const withDuplicate: ImportPreviewResult = { total: 3, valid: 2, errors: [duplicate], truncated: false };

    expect(isDuplicateImportError(duplicate)).toBe(true);
    expect(isDuplicateImportError(duplicateWithin)).toBe(true);
    expect(isDuplicateImportError(invalidType)).toBe(false);
    expect(summarizeImportPreview({ ...passed, errors: [duplicate, duplicateWithin, invalidType], valid: 0 })).toEqual({
      strictPassed: false,
      duplicateRowCount: 2,
      blockingRowCount: 1,
      truncated: false,
    });

    expect(canSubmitImportPreview(passed, 3, 'error')).toBe(true);
    expect(canSubmitImportPreview(withDuplicate, 3, 'skip')).toBe(true);
    expect(canSubmitImportPreview(withDuplicate, 3, 'error')).toBe(false);
    expect(canSubmitImportPreview({ ...passed, errors: [duplicate, invalidType], valid: 1 }, 3, 'skip')).toBe(false);
    expect(canSubmitImportPreview({ ...withDuplicate, truncated: true }, 3, 'skip')).toBe(false);
    expect(canSubmitImportPreview(withDuplicate, 4, 'skip')).toBe(false);
    expect(canSubmitImportPreview(null, 3, 'skip')).toBe(false);
  });
});
