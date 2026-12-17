import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/monaco-editor', () => ({ default: () => null }));
vi.mock('@/providers/theme-controller', () => ({ useThemeController: () => ({ isDark: false }) }));
vi.mock('@douyinfe/semi-ui', () => ({
  Button: () => null,
  SideSheet: () => null,
  Tabs: () => null,
  TabPane: () => null,
  Toast: { success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn(async () => true) }));

import type { DataGridColumn } from './types';
import {
  buildColumnMeta,
  buildDetailContent,
  findDetailColumn,
  formatJsonLossless,
} from './CellDetailDrawer';

describe('formatJsonLossless', () => {
  it('无损保留数字 / 字符串 token，仅按两空格缩进', () => {
    const raw = String.raw`{"id":123456789012345678901234567890,"price":1.00,"exp":1e+10,"name":"a\u0041\n\"b\"","empty":{},"list":[],"nested":{"flag":true,"nothing":null}}`;
    const expected = [
      '{',
      '  "id": 123456789012345678901234567890,',
      '  "price": 1.00,',
      '  "exp": 1e+10,',
      String.raw`  "name": "a\u0041\n\"b\"",`,
      '  "empty": {},',
      '  "list": [],',
      '  "nested": {',
      '    "flag": true,',
      '    "nothing": null',
      '  }',
      '}',
    ].join('\n');
    expect(formatJsonLossless(raw)).toBe(expected);
  });

  it('数组与嵌套结构正确缩进', () => {
    expect(formatJsonLossless('[1,{"a":[true,null]},[]]')).toBe([
      '[',
      '  1,',
      '  {',
      '    "a": [',
      '      true,',
      '      null',
      '    ]',
      '  },',
      '  []',
      ']',
    ].join('\n'));
  });

  it('拒绝非法 JSON', () => {
    expect(() => formatJsonLossless('{"a":1,}')).toThrow();
    expect(() => formatJsonLossless('{a:1}')).toThrow();
    expect(() => formatJsonLossless('1 2')).toThrow();
    expect(() => formatJsonLossless('')).toThrow();
    expect(() => formatJsonLossless('"\\q"')).toThrow();
  });
});

describe('buildDetailContent', () => {
  it('SQL NULL 标记为 isNull', () => {
    expect(buildDetailContent(null, true)).toMatchObject({ isNull: true, isJson: false, rawText: '' });
    expect(buildDetailContent(undefined, false)).toMatchObject({ isNull: true, isJson: false });
  });

  it('JSON 字符串保留原文，格式化结果不丢失数值精度', () => {
    const original = '  { "id": 9007199254740993, "amount": 1.2300 }  ';
    const detail = buildDetailContent(original, true);
    expect(detail.isNull).toBe(false);
    expect(detail.isJson).toBe(true);
    expect(detail.language).toBe('json');
    expect(detail.rawText).toBe(original);
    expect(detail.formattedText).toBe('{\n  "id": 9007199254740993,\n  "amount": 1.2300\n}');
  });

  it('字符串 "null" 与 SQL NULL 区分', () => {
    const detail = buildDetailContent('null', true);
    expect(detail).toMatchObject({ isNull: false, isJson: true, rawText: 'null', formattedText: 'null' });
  });

  it('对象值生成无损格式化 JSON，并保留紧凑原文', () => {
    const detail = buildDetailContent({ a: 1, b: [true, null] }, false);
    expect(detail).toMatchObject({
      isNull: false,
      isJson: true,
      rawText: '{"a":1,"b":[true,null]}',
      formattedText: '{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}',
    });
  });

  it('非 JSON 列中对象 / 数组形态的合法 JSON 自动识别', () => {
    expect(buildDetailContent('[1, 2]', false)).toMatchObject({
      isJson: true,
      rawText: '[1, 2]',
      formattedText: '[\n  1,\n  2\n]',
    });
  });

  it('非法 JSON 或普通文本按纯文本处理', () => {
    expect(buildDetailContent('{not json}', true)).toMatchObject({
      isJson: false,
      language: 'plaintext',
      rawText: '{not json}',
      formattedText: '{not json}',
    });
    expect(buildDetailContent('hello', false)).toMatchObject({
      isJson: false,
      language: 'plaintext',
      rawText: 'hello',
    });
  });
});

describe('findDetailColumn', () => {
  const columns: DataGridColumn[] = [{ name: 'id', dataType: 'bigint' }, { name: 'name', dataType: 'text' }];

  it('按列名查找列定义', () => {
    expect(findDetailColumn(columns, 'name')).toBe(columns[1]);
  });

  it('未知列或空列名返回 null', () => {
    expect(findDetailColumn(columns, 'missing')).toBeNull();
    expect(findDetailColumn(columns, null)).toBeNull();
    expect(findDetailColumn(columns, undefined)).toBeNull();
  });
});

describe('buildColumnMeta', () => {
  it('展示注释 / 类型 / 可空 / 默认值 / 主外键 / 标识列', () => {
    const column: DataGridColumn = {
      name: 'user_id',
      dataType: 'bigint',
      isPrimaryKey: true,
      nullable: false,
      comment: ' 用户 ID ',
      hasDefault: true,
      fk: { schema: 'public', table: 'users', columns: ['id'] },
      identity: 'by_default',
    };
    expect(buildColumnMeta(column, { user_id: 'nextval(...)' })).toEqual([
      { label: '注释', value: '用户 ID' },
      { label: '类型', value: 'bigint' },
      { label: '可空', value: '否' },
      { label: '默认', value: 'nextval(...)' },
      { label: '主键', value: '是' },
      { label: '外键', value: 'public.users(id)' },
      { label: '标识列', value: 'by_default' },
    ]);
  });

  it('未提供默认值映射时回退到 hasDefault，默认值映射的 null 显示为无', () => {
    expect(buildColumnMeta({
      name: 'status',
      dataType: 'text',
      hasDefault: true,
      isPrimaryKey: false,
      fk: null,
      generated: true,
    })).toEqual([
      { label: '类型', value: 'text' },
      { label: '默认', value: '有' },
      { label: '主键', value: '否' },
      { label: '外键', value: '无' },
      { label: '生成列', value: '是' },
    ]);
    expect(buildColumnMeta({ name: 'note', dataType: 'text' }, { note: null })).toContainEqual({
      label: '默认',
      value: '无',
    });
  });

  it('空列返回空元数据', () => {
    expect(buildColumnMeta(null)).toEqual([]);
  });
});
