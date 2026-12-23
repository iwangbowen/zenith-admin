import { describe, expect, it } from 'vitest';
import type { DbAdminBrowseRule, DbAdminBrowseSort } from '@zenith/shared/ops';
import type { FilterColumn } from './column-filter';
import {
  browseOperatorsForColumn,
  changeBrowseOperator,
  defaultBrowseRule,
  isEmptyTableFilterDraft,
  validateTableFilterDraft,
} from './table-filter-draft';

const columns: FilterColumn[] = [
  { name: 'id', dataType: 'integer', enumValues: null },
  { name: 'amount', dataType: 'numeric(10,2)', enumValues: null },
  { name: 'name', dataType: 'character varying', enumValues: null },
  { name: 'status', dataType: 'status_enum', enumValues: ['draft', 'published'] },
  { name: 'active', dataType: 'boolean', enumValues: null },
  { name: 'created_at', dataType: 'timestamp without time zone', enumValues: null },
  { name: 'birthday', dataType: 'date', enumValues: null },
  { name: 'owner_id', dataType: 'uuid', enumValues: null },
];

function validate(
  rules: readonly DbAdminBrowseRule[],
  overrides: Partial<Parameters<typeof validateTableFilterDraft>[0]> = {},
) {
  return validateTableFilterDraft({
    columns,
    rules,
    join: 'and',
    sort: [],
    where: '',
    canQuery: true,
    ...overrides,
  });
}

describe('db-admin browse filter draft', () => {
  it('picks defaults and operators by column type', () => {
    expect(defaultBrowseRule(columns[0])).toEqual({ column: 'id', op: 'eq', values: [''] });
    expect(defaultBrowseRule(columns[2])).toEqual({ column: 'name', op: 'ilike', values: [''] });
    expect(defaultBrowseRule(columns[3])).toEqual({ column: 'status', op: 'eq', values: [''] });
    expect(defaultBrowseRule(columns[4])).toEqual({ column: 'active', op: 'eq', values: [''] });
    expect(defaultBrowseRule(columns[5])).toEqual({ column: 'created_at', op: 'between', values: ['', ''] });
    expect(defaultBrowseRule(columns[6])).toEqual({ column: 'birthday', op: 'between', values: ['', ''] });

    expect(browseOperatorsForColumn(columns[0])).toContain('between');
    expect(browseOperatorsForColumn(columns[0])).not.toContain('ilike');
    expect(browseOperatorsForColumn(columns[2])).toContain('ilike');
    expect(browseOperatorsForColumn(columns[2])).not.toContain('between');
    expect(browseOperatorsForColumn(columns[3])).not.toContain('gt');
    expect(browseOperatorsForColumn(columns[3])).toContain('in');
    expect(browseOperatorsForColumn(columns[7])).not.toContain('between');
    expect(browseOperatorsForColumn(columns[5])).toContain('between');
  });

  it('converts values when switching operators', () => {
    const eq: DbAdminBrowseRule = { column: 'name', op: 'eq', values: ['draft'] };
    expect(changeBrowseOperator(eq, 'between')).toEqual({ column: 'name', op: 'between', values: ['draft', ''] });
    expect(changeBrowseOperator({ column: 'amount', op: 'between', values: ['1', '9'] }, 'in')).toEqual({
      column: 'amount',
      op: 'in',
      values: ['1', '9'],
    });
    expect(changeBrowseOperator({ column: 'name', op: 'in', values: ['a', 'b'] }, 'eq')).toEqual({
      column: 'name',
      op: 'eq',
      values: ['a'],
    });
    expect(changeBrowseOperator(eq, 'isnull')).toEqual({ column: 'name', op: 'isnull', values: [] });
    expect(changeBrowseOperator({ column: 'name', op: 'isnull', values: [] }, 'ilike')).toEqual({
      column: 'name',
      op: 'ilike',
      values: [''],
    });
  });

  it('keeps multiple rules on the same column, join and sort priority', () => {
    const rules: DbAdminBrowseRule[] = [
      { column: 'id', op: 'gte', values: [' 1 '] },
      { column: 'id', op: 'lt', values: ['10'] },
    ];
    const result = validate(rules, {
      join: 'or',
      sort: [
        { column: 'name', dir: 'desc' },
        { column: 'id', dir: 'asc' },
      ],
      where: '  "deleted_at" is null  ',
    });
    expect(result).toEqual({
      ok: true,
      draft: {
        filters: [
          { column: 'id', op: 'gte', values: ['1'] },
          { column: 'id', op: 'lt', values: ['10'] },
        ],
        join: 'or',
        sort: [
          { column: 'name', dir: 'desc' },
          { column: 'id', dir: 'asc' },
        ],
        where: '"deleted_at" is null',
      },
    });
    expect(validate(rules.slice(0, 1), { where: ' 1=1 ', canQuery: false })).toEqual({
      ok: true,
      draft: {
        filters: [{ column: 'id', op: 'gte', values: ['1'] }],
        join: 'and',
        sort: [],
        where: '',
      },
    });
  });

  it('validates typed scalar values', () => {
    expect(validate([{ column: 'id', op: 'eq', values: ['1.5'] }])).toMatchObject({
      ok: false,
      issue: { tab: 'conditions' },
    });
    expect(validate([{ column: 'amount', op: 'lt', values: ['abc'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'active', op: 'eq', values: ['yes'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'status', op: 'eq', values: ['archived'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'birthday', op: 'eq', values: ['2026-02-30'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'created_at', op: 'gt', values: ['2026-01-01 25:00:00'] }])).toMatchObject({
      ok: false,
    });
    expect(validate([{ column: 'owner_id', op: 'eq', values: ['not-a-uuid'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'name', op: 'ilike', values: ['  draft  '] }])).toEqual({
      ok: true,
      draft: expect.objectContaining({
        filters: [{ column: 'name', op: 'ilike', values: ['draft'] }],
      }),
    });
  });

  it('validates IN lists with trimming, deduplication and type checks', () => {
    expect(validate([{ column: 'status', op: 'in', values: ['draft', 'published', 'draft', ' '] }])).toEqual({
      ok: true,
      draft: expect.objectContaining({
        filters: [{ column: 'status', op: 'in', values: ['draft', 'published'] }],
      }),
    });
    expect(validate([{ column: 'id', op: 'in', values: ['1', '2.5'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'status', op: 'in', values: ['draft', 'archived'] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'name', op: 'in', values: [' ', ''] }])).toMatchObject({
      ok: false,
      issue: { message: expect.stringContaining('至少输入一个值') },
    });
  });

  it('validates numeric and date ranges', () => {
    expect(validate([{ column: 'amount', op: 'between', values: ['1.5', '10'] }])).toEqual({
      ok: true,
      draft: expect.objectContaining({
        filters: [{ column: 'amount', op: 'between', values: ['1.5', '10'] }],
      }),
    });
    expect(validate([{ column: 'amount', op: 'between', values: ['10', '1.5'] }])).toMatchObject({
      ok: false,
      issue: { message: expect.stringContaining('不能大于') },
    });
    expect(validate([{ column: 'amount', op: 'between', values: ['1', ''] }])).toMatchObject({ ok: false });
    expect(validate([{ column: 'birthday', op: 'between', values: ['2026-01-01', '2026-01-31'] }])).toMatchObject({
      ok: true,
    });
    expect(validate([{ column: 'birthday', op: 'between', values: ['2026-02-01', '2026-01-31'] }])).toMatchObject({
      ok: false,
      issue: { message: expect.stringContaining('晚于') },
    });
    expect(
      validate([{ column: 'created_at', op: 'between', values: ['2026-01-01 00:00:00', '2026-01-01 23:59:59'] }]),
    ).toMatchObject({ ok: true });
    expect(validate([{ column: 'name', op: 'between', values: ['a', 'b'] }])).toMatchObject({
      ok: false,
      issue: { message: expect.stringContaining('不支持') },
    });
  });

  it('handles null checks without values', () => {
    expect(validate([{ column: 'name', op: 'isnull', values: ['ignored'] }])).toEqual({
      ok: true,
      draft: expect.objectContaining({
        filters: [{ column: 'name', op: 'isnull', values: [] }],
      }),
    });
    expect(validate([{ column: 'name', op: 'notnull', values: [] }])).toMatchObject({ ok: true });
  });

  it('rejects invalid columns and duplicate sort columns', () => {
    expect(validate([{ column: '', op: 'ilike', values: ['a'] }])).toMatchObject({
      ok: false,
      issue: { tab: 'conditions', message: expect.stringContaining('请选择字段') },
    });
    expect(validate([{ column: 'missing', op: 'eq', values: ['1'] }])).toMatchObject({
      ok: false,
      issue: { tab: 'conditions', message: expect.stringContaining('字段不存在') },
    });
    const duplicateSort: DbAdminBrowseSort[] = [
      { column: 'name', dir: 'asc' },
      { column: 'name', dir: 'desc' },
    ];
    expect(validate([], { sort: duplicateSort })).toMatchObject({
      ok: false,
      issue: { tab: 'sort', message: expect.stringContaining('不能重复') },
    });
    expect(validate([], { sort: [{ column: 'missing', dir: 'asc' }] })).toMatchObject({
      ok: false,
      issue: { tab: 'sort', message: expect.stringContaining('字段不存在') },
    });
  });

  it('detects empty drafts', () => {
    expect(isEmptyTableFilterDraft({ filters: [], join: 'and', sort: [], where: '' })).toBe(true);
    expect(isEmptyTableFilterDraft({ filters: [], join: 'and', sort: [], where: '"id" > 0' })).toBe(false);
    expect(isEmptyTableFilterDraft({ filters: [], join: 'and', sort: [{ column: 'id', dir: 'asc' }], where: '' })).toBe(
      false,
    );
    expect(
      isEmptyTableFilterDraft({
        filters: [{ column: 'id', op: 'eq', values: ['1'] }],
        join: 'and',
        sort: [],
        where: '',
      }),
    ).toBe(false);
  });
});
