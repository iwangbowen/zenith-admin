import { describe, expect, it } from 'vitest';
import type { DbAdminColumn } from '@zenith/shared/ops';
import {
  buildInsertValues,
  buildUpdateChanges,
  coerceImportCell,
  columnHasDefault,
  isColumnReadOnly,
  parseFieldDraft,
  type FieldDraft,
} from './column-value';

function column(overrides: Partial<DbAdminColumn> & Pick<DbAdminColumn, 'name' | 'dataType'>): DbAdminColumn {
  return {
    isNullable: true,
    defaultValue: null,
    identity: null,
    generated: false,
    isPrimaryKey: false,
    comment: null,
    maxLength: null,
    enumValues: null,
    ...overrides,
  };
}

describe('column-value 字段转换', () => {
  it('numeric / integer 保留精确文本，不经过 JS Number', () => {
    const numeric = column({ name: 'amount', dataType: 'numeric(30,10)', isNullable: false });
    const large = '123456789012345678901234567890.1234567890';
    expect(parseFieldDraft({ mode: 'value', text: large }, numeric)).toEqual({ ok: true, value: large });
    const changes = buildUpdateChanges({ amount: { mode: 'value', text: large } }, [numeric], {
      amount: '1.0000000000',
    });
    expect(changes).toEqual({ ok: true, values: { amount: large } });

    const integer = column({ name: 'big_id', dataType: 'bigint', isNullable: false });
    expect(parseFieldDraft({ mode: 'value', text: '9007199254740993' }, integer)).toEqual({
      ok: true,
      value: '9007199254740993',
    });
    expect(parseFieldDraft({ mode: 'value', text: '1.5' }, integer).ok).toBe(false);
  });

  it('区分数据库默认值、SQL NULL、空字符串与 JSON null', () => {
    const text = column({ name: 'note', dataType: 'character varying(50)', defaultValue: "'x'" });
    expect(parseFieldDraft({ mode: 'default' }, text)).toEqual({ ok: true, value: undefined, omit: true });
    expect(parseFieldDraft({ mode: 'null' }, text)).toEqual({ ok: true, value: null });
    expect(parseFieldDraft({ mode: 'value', text: '' }, text)).toEqual({ ok: true, value: '' });

    const nonNullableText = column({ name: 'title', dataType: 'text', isNullable: false });
    expect(parseFieldDraft({ mode: 'value', text: '' }, nonNullableText)).toEqual({ ok: true, value: '' });
    expect(parseFieldDraft({ mode: 'null' }, nonNullableText).ok).toBe(false);

    const json = column({ name: 'payload', dataType: 'jsonb' });
    expect(parseFieldDraft({ mode: 'null' }, json)).toEqual({ ok: true, value: null });
    expect(parseFieldDraft({ mode: 'value', text: 'null' }, json)).toEqual({ ok: true, value: 'null' });
    expect(parseFieldDraft({ mode: 'value', text: '{"n":12345678901234567890}' }, json)).toEqual({
      ok: true,
      value: '{"n":12345678901234567890}',
    });
    expect(parseFieldDraft({ mode: 'value', text: '{bad' }, json).ok).toBe(false);
  });

  it('PG 数组按字面量文本提交', () => {
    const array = column({ name: 'tags', dataType: 'integer[]' });
    expect(parseFieldDraft({ mode: 'value', text: '{1,2,9007199254740993}' }, array)).toEqual({
      ok: true,
      value: '{1,2,9007199254740993}',
    });
    expect(parseFieldDraft({ mode: 'value', text: '[1,2]' }, array).ok).toBe(false);
  });

  it('只读 generated / identity always，identity by_default 可按默认值省略', () => {
    const generated = column({ name: 'total', dataType: 'numeric', generated: true });
    const identityAlways = column({ name: 'id', dataType: 'bigint', identity: 'always', isNullable: false });
    const identityByDefault = column({ name: 'seq', dataType: 'bigint', identity: 'by_default', isNullable: false });
    expect(isColumnReadOnly(generated)).toBe(true);
    expect(isColumnReadOnly(identityAlways)).toBe(true);
    expect(isColumnReadOnly(identityByDefault)).toBe(false);
    expect(columnHasDefault(identityByDefault)).toBe(true);

    const result = buildInsertValues(
      {
        total: { mode: 'value', text: '99' },
        id: { mode: 'value', text: '1' },
        seq: { mode: 'default' },
        name: { mode: 'value', text: 'ok' },
      },
      [generated, identityAlways, identityByDefault, column({ name: 'name', dataType: 'text', isNullable: false })],
    );
    expect(result).toEqual({ ok: true, values: { name: 'ok' } });
  });

  it('编辑只输出与初始有效行不同的字段', () => {
    const columns = [
      column({ name: 'id', dataType: 'integer', isPrimaryKey: true, isNullable: false }),
      column({ name: 'name', dataType: 'text', isNullable: false }),
      column({ name: 'flag', dataType: 'boolean', isNullable: false }),
    ];
    const drafts: Record<string, FieldDraft> = {
      id: { mode: 'value', text: '7' },
      name: { mode: 'value', text: 'changed' },
      flag: { mode: 'value', text: 'true' },
    };
    expect(buildUpdateChanges(drafts, columns, { id: 7, name: 'old', flag: true })).toEqual({
      ok: true,
      values: { name: 'changed' },
    });
  });

  it('保留 JSON 大整数的改变，允许创建全默认行', () => {
    const payload = column({ name: 'payload', dataType: 'jsonb', defaultValue: "'{}'::jsonb" });
    const original = { payload: '{"id": 9007199254740992}' };
    const next = { payload: { mode: 'value' as const, text: '{"id":9007199254740993}' } };
    expect(buildUpdateChanges(next, [payload], original)).toEqual({
      ok: true,
      values: { payload: '{"id":9007199254740993}' },
    });
    expect(buildInsertValues({ payload: { mode: 'default' } }, [payload])).toEqual({ ok: true, values: {} });
  });

  it('导入纯类型转换保留数字 / JSON / 数组文本精度', () => {
    expect(coerceImportCell('9007199254740993', 'bigint')).toBe('9007199254740993');
    expect(coerceImportCell('12345678901234567890.50', 'numeric(30,2)')).toBe('12345678901234567890.50');
    expect(coerceImportCell('{"n":12345678901234567890}', 'jsonb')).toBe('{"n":12345678901234567890}');
    expect(coerceImportCell('{1,9007199254740993}', 'bigint[]')).toBe('{1,9007199254740993}');
    expect(coerceImportCell('true', 'boolean')).toBe(true);
    expect(coerceImportCell('  ', 'text')).toBeNull();
  });
});
