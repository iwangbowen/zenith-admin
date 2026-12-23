import { describe, expect, it } from 'vitest';
import { encodeDbAdminCsv, encodeDbAdminCsvCell, encodeDbAdminCsvHeader, parseDbAdminCsv } from './db-admin-csv';
import { dbAdminContract } from './contracts/db-admin';

const columns = [
  { name: 'id', dataType: 'bigint' },
  { name: 'amount', dataType: 'numeric(30,4)' },
  { name: 'note', dataType: 'text' },
  { name: 'flag', dataType: 'boolean' },
  { name: 'payload', dataType: 'jsonb' },
];

describe('db-admin 可回导 PostgreSQL CSV', () => {
  it('区分带引号空串与不带引号 NULL，并保留原字符串 / 精确负小数 / 文本 NULL', () => {
    const rows = [
      { id: '900719925474099312345', amount: '-0.0000', note: '', flag: false, payload: '{"n":1.50}' },
      { id: '2', amount: '-123456789012345.6789', note: null, flag: true, payload: null },
      { id: '3', amount: null, note: 'NULL', flag: null, payload: 'null' },
      { id: '4', amount: '-12.3400', note: '=1+1', flag: null, payload: null },
      { id: '5', amount: '0.0000', note: 'a,b"c\nd', flag: null, payload: null },
      { id: '6', amount: '1.0000', note: '  spaced  ', flag: null, payload: null },
    ];

    const csv = encodeDbAdminCsv(columns, rows, 'reimport');
    expect(csv).toBe(
      [
        'id,amount,note,flag,payload',
        '900719925474099312345,-0.0000,"",false,"{""n"":1.50}"',
        '2,-123456789012345.6789,,true,',
        '3,,NULL,,null',
        '4,-12.3400,=1+1,,',
        '5,0.0000,"a,b""c\nd",,',
        '6,1.0000,"  spaced  ",,',
      ].join('\n'),
    );

    const parsed = parseDbAdminCsv(csv, 'reimport');
    expect(parsed.headers).toEqual(['id', 'amount', 'note', 'flag', 'payload']);
    expect(parsed.rows).toEqual(
      rows.map((row) => ({
        id: row.id,
        amount: row.amount,
        note: row.note,
        flag: row.flag === null ? null : String(row.flag),
        payload: row.payload,
      })),
    );
  });

  it('短行缺失的尾部字段保持省略，不折叠为 NULL 或空串', () => {
    const parsed = parseDbAdminCsv('a,b,c\n1,"",\n2\n3,,\n', 'reimport');
    expect(parsed.rows[0]).toEqual({ a: '1', b: '', c: null });
    expect(Object.hasOwn(parsed.rows[0]!, 'c')).toBe(true);
    expect(parsed.rows[1]).toEqual({ a: '2' });
    expect(Object.hasOwn(parsed.rows[1]!, 'b')).toBe(false);
    expect(Object.hasOwn(parsed.rows[1]!, 'c')).toBe(false);
    expect(parsed.rows[2]).toEqual({ a: '3', b: null, c: null });
  });

  it('保留单列空行中的 SQL NULL 和列名中的空白', () => {
    const rows = [{ ' note ': null }, { ' note ': '' }, { ' note ': null }];
    const csv = encodeDbAdminCsv([{ name: ' note ' }], rows, 'reimport');
    expect(csv).toBe('" note "\n\n""\n\n');
    expect(parseDbAdminCsv(csv, 'reimport')).toEqual({ headers: [' note '], rows });
  });

  it('普通 CSV 模式不引入 NULL 语义：未加引号空字段与 "" 一样按空串解析', () => {
    const parsed = parseDbAdminCsv('a,b,c\n1,,\n2,""\n3\n', 'standard');
    expect(parsed.rows[0]).toEqual({ a: '1', b: '', c: '' });
    expect(parsed.rows[1]).toEqual({ a: '2', b: '' });
    expect(parsed.rows[2]).toEqual({ a: '3' });
  });

  it('未闭合引号报错', () => {
    expect(() => parseDbAdminCsv('a,b\n1,"broken', 'reimport')).toThrow(/未闭合/);
  });
});

describe('db-admin Excel 安全 CSV', () => {
  it('文本列保持办公防公式策略，数值列普通负值不带单引号', () => {
    expect(encodeDbAdminCsvCell('=1+1', 'text', 'excel')).toBe("'=1+1");
    expect(encodeDbAdminCsvCell('+cmd', 'text', 'excel')).toBe("'+cmd");
    expect(encodeDbAdminCsvCell('-12.30', 'text', 'excel')).toBe("'-12.30");
    expect(encodeDbAdminCsvCell('-12.30', 'numeric(30,4)', 'excel')).toBe('-12.30');
    expect(encodeDbAdminCsvCell('-0.0000', 'numeric', 'excel')).toBe('-0.0000');
    expect(encodeDbAdminCsvCell('-9007199254740993', 'bigint', 'excel')).toBe('-9007199254740993');
    expect(encodeDbAdminCsvCell('=SUM(1,2)', 'numeric', 'excel')).toBe('"\'=SUM(1,2)"');
    expect(encodeDbAdminCsvCell('=SUM(1,2)', 'integer', 'excel')).toBe('"\'=SUM(1,2)"');
  });

  it('NULL / 空串输出空字段，对象按 JSON 文本转义，默认模式为 Excel 安全', () => {
    const rows = [{ id: 1, amount: '-12.30', note: '=1+1', flag: false, payload: { n: 1 } }];
    expect(encodeDbAdminCsv(columns, rows)).toBe(
      ['id,amount,note,flag,payload', '1,-12.30,\'=1+1,false,"{""n"":1}"'].join('\n'),
    );
    expect(encodeDbAdminCsvCell(null, 'text', 'excel')).toBe('');
    expect(encodeDbAdminCsvCell('', 'text', 'excel')).toBe('');
    expect(encodeDbAdminCsvHeader([{ name: '=a', dataType: 'text' }], 'excel')).toBe("'=a");
  });

  it('导出契约默认 Excel 安全模式，显式接受可回导模式', () => {
    const body = dbAdminContract.exportBrowseCsv.body!;
    expect(body.parse({})).toEqual({ mode: 'excel' });
    expect(body.parse({ mode: 'reimport', filters: [{ column: 'id', op: 'eq', values: ['1'] }] })).toMatchObject({
      mode: 'reimport',
      filters: [{ column: 'id', op: 'eq', values: ['1'] }],
    });
    expect(() => body.parse({ mode: 'unknown' })).toThrow();
  });
});
