import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeColumn {
  name: string;
  type: number;
}

const h = vi.hoisted(() => {
  const state = {
    columns: [] as FakeColumn[],
    batches: [] as Array<Array<Record<string, unknown>>>,
  };

  const defaultParsers: Record<number, (raw: string) => unknown> = {
    16: (raw) => raw === 't',
    23: (raw) => Number(raw),
    114: (raw) => JSON.parse(raw),
    3802: (raw) => JSON.parse(raw),
    1184: (raw) => new Date(raw.replace(' ', 'T').replace(/\.(\d{3})\d+/, '.$1')),
  };

  function decodeRows(
    selector:
      | ((column: {
          type: number;
          parser: ((raw: string) => unknown) | null;
        }) => ((raw: string) => unknown) | null | undefined)
      | null,
  ): Array<Record<string, unknown>> {
    const rows = state.batches.flat().map((raw) => {
      const out: Record<string, unknown> = {};
      for (const column of state.columns) {
        const value = raw[column.name];
        if (value === null || value === undefined) {
          out[column.name] = null;
          continue;
        }
        const fallback = defaultParsers[column.type] ?? null;
        const parser = selector ? selector({ type: column.type, parser: fallback }) : fallback;
        out[column.name] = parser ? parser(value as string) : value;
      }
      return out;
    });
    return Object.assign(rows, {
      columns: state.columns.map((column) => ({
        name: column.name,
        type: column.type,
        parser: defaultParsers[column.type] ?? null,
      })),
    });
  }

  function makeQuery() {
    let selector: Parameters<typeof decodeRows>[0] = null;
    const query = {
      parsers(fn: typeof selector) {
        selector = fn;
        return query;
      },
      cursor() {
        return (async function* () {
          yield decodeRows(selector);
        })();
      },
      then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
        try {
          resolve(decodeRows(selector));
        } catch (error) {
          reject(error);
        }
      },
    };
    return query;
  }

  const tx = { unsafe: vi.fn(() => makeQuery()) };

  return { state, tx, decodeRows };
});

vi.mock('../../db', () => ({
  db: {
    execute: vi.fn(),
    insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
  },
  adminPgClient: {
    begin: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(h.tx)),
  },
}));
vi.mock('../../lib/db-readonly-role', () => ({ applyReadonlyTransactionGuards: vi.fn(async () => undefined) }));
vi.mock('../../lib/context', () => ({ currentUserId: () => 1 }));
vi.mock('../../lib/logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

import { executeReadonlyQuery, exportQueryCsv, exportQueryJson } from './console';
import { withSystemDbScope } from '../../db/scope';

const scoped = <T>(fn: () => Promise<T>): Promise<T> => withSystemDbScope('test:console-export', fn);

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

function seedExactRow() {
  h.state.columns = [
    { name: 'doc', type: 3802 },
    { name: 'json_null', type: 114 },
    { name: 'sql_null', type: 3802 },
    { name: 'amount', type: 1700 },
    { name: 'big', type: 20 },
    { name: 'created_at', type: 1184 },
    { name: 'flag', type: 16 },
  ];
  h.state.batches = [
    [
      {
        doc: '{"id":9007199254740993,"nested":{"amount":1.2300}}',
        json_null: 'null',
        sql_null: null,
        amount: '9007199254740993.123456',
        big: '9007199254740993',
        created_at: '2026-01-02 03:04:05.123456+00',
        flag: 't',
      },
    ],
  ];
}

describe('SQL 控制台精确值解码', () => {
  beforeEach(() => {
    h.tx.unsafe.mockClear();
    seedExactRow();
  });

  it('查询结果保留 JSON / numeric / bigint / 微秒时间原始值，布尔仍为布尔', async () => {
    const result = await scoped(() => executeReadonlyQuery('SELECT 1'));
    expect(result.rows[0]).toEqual({
      doc: '{"id":9007199254740993,"nested":{"amount":1.2300}}',
      json_null: 'null',
      sql_null: null,
      amount: '9007199254740993.123456',
      big: '9007199254740993',
      created_at: '2026-01-02 03:04:05.123456+00',
      flag: true,
    });
    expect(result.columns.map((c) => c.dataType)).toEqual([
      'jsonb',
      'json',
      'jsonb',
      'numeric',
      'int8',
      'timestamptz',
      'bool',
    ]);
  });

  it('CSV 导出保留精确文本，JSON null 与 SQL NULL 可区分', async () => {
    h.state.batches[0]![0]!.amount = '-9007199254740993.123456';
    const csv = await readStream(await scoped(() => exportQueryCsv('SELECT 1')));
    expect(csv).toContain('doc,json_null,sql_null,amount,big,created_at,flag');
    expect(csv).toContain('"{""id"":9007199254740993,""nested"":{""amount"":1.2300}}"');
    expect(csv).toContain(',null,,-9007199254740993.123456,9007199254740993,2026-01-02 03:04:05.123456+00,true');
  });

  it('JSON 导出对 JSON 列输出原始 token，对精确数字输出原始数字 token，文件仍是有效 JSON', async () => {
    const text = await readStream(await scoped(() => exportQueryJson('SELECT 1')));
    expect(text).toContain('"doc":{"id":9007199254740993,"nested":{"amount":1.2300}}');
    expect(text).toContain('"json_null":null');
    expect(text).toContain('"sql_null":null');
    expect(text).toContain('"amount":9007199254740993.123456');
    expect(text).toContain('"big":9007199254740993');
    expect(text).toContain('"created_at":"2026-01-02 03:04:05.123456+00"');
    expect(text).toContain('"flag":true');
    expect(() => JSON.parse(text)).not.toThrow();
  });
});
