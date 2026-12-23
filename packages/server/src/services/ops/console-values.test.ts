import { describe, expect, it } from 'vitest';
import {
  consoleQueryParsers,
  createConsoleJsonRowSerializer,
  readConsoleColumns,
  serializeConsoleJsonValue,
} from './console-values';

describe('consoleQueryParsers', () => {
  it('精确类型 OID 返回原文解析器，不经过 JSON.parse / 时间 Date 转换', () => {
    for (const oid of [114, 3802, 20, 1700, 1082, 1083, 1266, 1114, 1184, 1186, 199, 3807, 1016, 1231, 1115, 1185]) {
      const parse = consoleQueryParsers({
        type: oid,
        parser: () => {
          throw new Error('不应调用默认解析器');
        },
      });
      expect(parse).toBeTypeOf('function');
      expect(parse!('{"id":9007199254740993,"v":"2026-01-02 03:04:05.123456+00"}')).toBe(
        '{"id":9007199254740993,"v":"2026-01-02 03:04:05.123456+00"}',
      );
    }
  });

  it('布尔 / int4 等类型沿用列默认解析器，保持图表与网格兼容', () => {
    const boolParser = (raw: string) => raw === 't';
    const intParser = Number;
    expect(consoleQueryParsers({ type: 16, parser: boolParser })).toBe(boolParser);
    expect(consoleQueryParsers({ type: 23, parser: intParser })).toBe(intParser);
    expect(consoleQueryParsers({ type: 23, parser: null })).toBeNull();
  });
});

describe('readConsoleColumns', () => {
  it('提取 postgres-js Result.columns 的名称与 OID；无元信息时返回空数组', () => {
    expect(
      readConsoleColumns({
        columns: [{ name: 'doc', type: 3802 }, { name: 'amount', type: 1700 }, { name: 'weird' }],
      }),
    ).toEqual([
      { name: 'doc', oid: 3802 },
      { name: 'amount', oid: 1700 },
      { name: 'weird', oid: null },
    ]);
    expect(readConsoleColumns({})).toEqual([]);
    expect(readConsoleColumns(null)).toEqual([]);
  });
});

describe('serializeConsoleJsonValue', () => {
  it('json / jsonb 原样输出 token，SQL NULL 与 JSON null 都保持有效 JSON', () => {
    expect(serializeConsoleJsonValue('{"id":9007199254740993,"amount":1.2300}', 3802)).toBe(
      '{"id":9007199254740993,"amount":1.2300}',
    );
    expect(serializeConsoleJsonValue('null', 114)).toBe('null');
    expect(serializeConsoleJsonValue(null, 3802)).toBe('null');
  });

  it('numeric / bigint 精确数字输出为 JSON 数字 token，非法数字退回字符串', () => {
    expect(serializeConsoleJsonValue('9007199254740993.123456', 1700)).toBe('9007199254740993.123456');
    expect(serializeConsoleJsonValue('-9007199254740993', 20)).toBe('-9007199254740993');
    expect(serializeConsoleJsonValue('NaN', 1700)).toBe('"NaN"');
    expect(serializeConsoleJsonValue('Infinity', 1700)).toBe('"Infinity"');
  });

  it('时间保留微秒字符串，布尔与文本正常转义', () => {
    expect(serializeConsoleJsonValue('2026-01-02 03:04:05.123456+00', 1184)).toBe('"2026-01-02 03:04:05.123456+00"');
    expect(serializeConsoleJsonValue(true, 16)).toBe('true');
    expect(serializeConsoleJsonValue('a"b\n', 25)).toBe('"a\\"b\\n"');
  });
});

describe('createConsoleJsonRowSerializer', () => {
  it('按列 OID 组合精确行 JSON，且输出是有效 JSON', () => {
    const columns = [
      { name: 'doc', oid: 3802 },
      { name: 'json_null', oid: 114 },
      { name: 'sql_null', oid: 3802 },
      { name: 'amount', oid: 1700 },
      { name: 'big', oid: 20 },
      { name: 'created_at', oid: 1184 },
      { name: 'flag', oid: 16 },
      { name: 'note', oid: 25 },
    ];
    const serialize = createConsoleJsonRowSerializer(columns);
    const line = serialize({
      doc: '{"id":9007199254740993,"nested":{"amount":1.2300}}',
      json_null: 'null',
      sql_null: null,
      amount: '9007199254740993.123456',
      big: '-9007199254740993',
      created_at: '2026-01-02 03:04:05.123456+00',
      flag: true,
      note: 'quote"line\n',
    });
    expect(line).toContain('"doc":{"id":9007199254740993,"nested":{"amount":1.2300}}');
    expect(line).toContain('"json_null":null');
    expect(line).toContain('"sql_null":null');
    expect(line).toContain('"amount":9007199254740993.123456');
    expect(line).toContain('"big":-9007199254740993');
    expect(line).toContain('"created_at":"2026-01-02 03:04:05.123456+00"');
    expect(line).toContain('"flag":true');
    expect(() => JSON.parse(line)).not.toThrow();
  });
});
