import { describe, expect, it } from 'vitest';
import type { DbAdminForeignKey, DbAdminTableItem } from '@zenith/shared/ops';
import {
  applyForeignKeyNavigation,
  browseCriteriaKey,
  browseRuleLabel,
  browseSortLabel,
  buildTableBrowseBody,
  closeWorkspaceTab,
  createBrowseCriteria,
  createCriteriaFromDraft,
  encodedFromRules,
  findLoadedRowMatches,
  foreignKeyTarget,
  nextFindIndex,
  openWorkspaceTab,
  parseStoredTableKeys,
  patchWorkspaceBrowse,
  pushRecentTableKey,
  replaceColumnRules,
  ruleFromLegacyFilter,
  rulesFromLegacyFilters,
  TABLE_BROWSE_PAGE_SIZES,
  togglePinnedTableKey,
  type WorkspaceTableTab,
} from './table-workspace';

function table(name: string, schema = 'public'): DbAdminTableItem {
  return {
    schema,
    name,
    kind: 'table',
    rowEstimate: 10,
    sizeBytes: 1024,
    sizeText: '1 KB',
    comment: null,
  };
}

function foreignKey(overrides: Partial<DbAdminForeignKey> = {}): DbAdminForeignKey {
  return {
    name: 'fk_orders_customer',
    columns: ['tenant_id', 'customer_id'],
    referencedSchema: 'public',
    referencedTable: 'customers',
    referencedColumns: ['tenant_id', 'id'],
    onUpdate: 'NO ACTION',
    onDelete: 'NO ACTION',
    ...overrides,
  };
}

describe('table-workspace browse criteria', () => {
  it('builds POST body with multi filters, multi sort, search, where and pagination', () => {
    const criteria = createBrowseCriteria({
      rules: [
        { column: 'status', op: 'in', values: ['A', 'B'] },
        { column: 'created_at', op: 'between', values: ['2026-01-01', '2026-01-31'] },
      ],
      join: 'or',
      sort: [
        { column: 'id', dir: 'desc' },
        { column: 'name', dir: 'asc' },
      ],
      search: '  hello ',
      where: ' deleted_at IS NULL ',
    });
    expect(buildTableBrowseBody(criteria, 2, 50)).toEqual({
      filters: [
        { column: 'status', op: 'in', values: ['A', 'B'] },
        { column: 'created_at', op: 'between', values: ['2026-01-01', '2026-01-31'] },
      ],
      join: 'or',
      sort: [
        { column: 'id', dir: 'desc' },
        { column: 'name', dir: 'asc' },
      ],
      search: 'hello',
      where: 'deleted_at IS NULL',
      page: 2,
      pageSize: 50,
    });
  });

  it('omits empty conditions and keeps criteria key stable', () => {
    const empty = createBrowseCriteria({ rules: [], join: 'or', sort: [], search: '  ', where: '' });
    expect(empty).toEqual({});
    const one = createBrowseCriteria({
      rules: [{ column: 'id', op: 'eq', values: ['1'] }],
      join: 'and',
      sort: [],
      search: '',
      where: '',
    });
    const reordered = {
      join: 'and' as const,
      filters: [{ values: ['1'], op: 'eq' as const, column: 'id' }],
    };
    expect(browseCriteriaKey(one)).toBe(browseCriteriaKey(reordered));
    expect(browseCriteriaKey(one)).not.toBe(browseCriteriaKey({ ...one, join: 'or' }));
  });

  it('creates check criteria from filter sheet draft while preserving current search', () => {
    expect(
      createCriteriaFromDraft(
        {
          filters: [{ column: 'age', op: 'gte', values: ['18'] }],
          join: 'or',
          sort: [{ column: 'age', dir: 'asc' }],
          where: 'active',
        },
        'alice',
      ),
    ).toEqual({
      filters: [{ column: 'age', op: 'gte', values: ['18'] }],
      join: 'or',
      sort: [{ column: 'age', dir: 'asc' }],
      search: 'alice',
      where: 'active',
    });
  });

  it('exposes page size choices 20 / 50 / 100 / 200', () => {
    expect([...TABLE_BROWSE_PAGE_SIZES]).toEqual([20, 50, 100, 200]);
  });

  it('adds optional browse mode and cursor for scroll batches without breaking default body', () => {
    const criteria = { filters: [{ column: 'id', op: 'eq' as const, values: ['1'] }] };
    expect(buildTableBrowseBody(criteria, 1, 200, { mode: 'scroll' })).toEqual({
      filters: [{ column: 'id', op: 'eq', values: ['1'] }],
      page: 1,
      pageSize: 200,
      mode: 'scroll',
    });
    expect(buildTableBrowseBody(criteria, 2, 200, { mode: 'scroll', cursor: 'next-1' })).toEqual({
      filters: [{ column: 'id', op: 'eq', values: ['1'] }],
      page: 2,
      pageSize: 200,
      mode: 'scroll',
      cursor: 'next-1',
    });
    expect(buildTableBrowseBody(criteria, 3, 50, { mode: 'page', cursor: '' })).toEqual({
      filters: [{ column: 'id', op: 'eq', values: ['1'] }],
      page: 3,
      pageSize: 50,
      mode: 'page',
    });
  });
});

describe('table-workspace legacy column filters to rules', () => {
  it('converts quick filter op|value and keyword encodings into rules', () => {
    expect(ruleFromLegacyFilter('name', 'ilike|ali')).toEqual({ column: 'name', op: 'ilike', values: ['ali'] });
    expect(ruleFromLegacyFilter('id', 'eq|42')).toEqual({ column: 'id', op: 'eq', values: ['42'] });
    expect(ruleFromLegacyFilter('deleted_at', 'isnull|')).toEqual({ column: 'deleted_at', op: 'isnull', values: [] });
    expect(ruleFromLegacyFilter('created_at', 'between|["2026-01-01","2026-01-02"]')).toEqual({
      column: 'created_at',
      op: 'between',
      values: ['2026-01-01', '2026-01-02'],
    });
    expect(ruleFromLegacyFilter('name', 'legacy keyword')).toEqual({
      column: 'name',
      op: 'ilike',
      values: ['legacy keyword'],
    });
    expect(ruleFromLegacyFilter('name', 'ilike|   ')).toBeNull();
  });

  it('replaces only the column quick filter and keeps other multi-filters', () => {
    const existing = [
      { column: 'name', op: 'ilike' as const, values: ['a'] },
      { column: 'status', op: 'in' as const, values: ['x', 'y'] },
    ];
    expect(replaceColumnRules(existing, 'name', { column: 'name', op: 'eq', values: ['b'] })).toEqual([
      { column: 'status', op: 'in', values: ['x', 'y'] },
      { column: 'name', op: 'eq', values: ['b'] },
    ]);
    expect(replaceColumnRules(existing, 'name', null)).toEqual([{ column: 'status', op: 'in', values: ['x', 'y'] }]);
  });

  it('renders header value only for single legacy-compatible rule and shows multi rule summary', () => {
    const rules = [
      { column: 'name', op: 'ilike' as const, values: ['ali'] },
      { column: 'id', op: 'in' as const, values: ['1', '2'] },
    ];
    expect(encodedFromRules(rules, 'name')).toBe('ilike|ali');
    expect(encodedFromRules(rules, 'id')).toBe('');
    expect(
      encodedFromRules([{ column: 'created_at', op: 'between', values: ['2026-01-01', '2026-01-02'] }], 'created_at'),
    ).toBe('between|["2026-01-01","2026-01-02"]');
    expect(rulesFromLegacyFilters({ id: 'eq|1', name: 'ilike|x' })).toHaveLength(2);
    expect(browseRuleLabel(rules[1])).toContain('(1, 2)');
    expect(browseSortLabel({ column: 'id', dir: 'desc' })).toBe('id 降序');
  });
});

describe('table-workspace find in loaded rows', () => {
  it('finds matches case-insensitively across loaded row values without hidden keys', () => {
    const rows = [
      { id: 1, name: 'Alice', meta: { city: 'Paris' } },
      { id: 2, name: 'Bob', __internal: 'alice' },
      { id: 3, name: null, note: 'ALICE in note' },
    ];
    expect(findLoadedRowMatches(rows, 'alice')).toEqual([0, 2]);
    expect(findLoadedRowMatches(rows, 'paris')).toEqual([0]);
    expect(findLoadedRowMatches(rows, '   ')).toEqual([]);
  });

  it('cycles previous / next match indexes', () => {
    expect(nextFindIndex(3, 2, 1)).toBe(0);
    expect(nextFindIndex(3, 0, -1)).toBe(2);
    expect(nextFindIndex(0, 0, 1)).toBe(-1);
  });
});

describe('table-workspace composite foreign keys', () => {
  it('builds exact rules for every referenced column in composite key order', () => {
    const fk = foreignKey();
    const target = foreignKeyTarget(fk, {
      tenant_id: 7,
      customer_id: 'c-9',
      name: 'ignored',
    });
    expect(target).toEqual({
      schema: 'public',
      table: 'customers',
      rules: [
        { column: 'tenant_id', op: 'eq', values: ['7'] },
        { column: 'id', op: 'eq', values: ['c-9'] },
      ],
    });
  });

  it('blocks jump when any composite key value is NULL / undefined', () => {
    const fk = foreignKey();
    expect(foreignKeyTarget(fk, { tenant_id: null, customer_id: 'c-9' })).toBeNull();
    expect(foreignKeyTarget(fk, { tenant_id: 7, customer_id: undefined })).toBeNull();
    expect(foreignKeyTarget(foreignKey({ columns: ['only'], referencedColumns: ['a', 'b'] }), { only: 1 })).toBeNull();
  });

  it('supports single-column foreign key and numeric zero value', () => {
    const fk = foreignKey({
      columns: ['owner_id'],
      referencedColumns: ['id'],
      referencedTable: 'users',
    });
    expect(foreignKeyTarget(fk, { owner_id: 0 })?.rules).toEqual([{ column: 'id', op: 'eq', values: ['0'] }]);
  });
});

describe('table-workspace tabs and navigation context', () => {
  it('reuses an existing tab for the same table and preserves its browse state', () => {
    const orders = table('orders');
    let tabs: WorkspaceTableTab[] = [];
    const first = openWorkspaceTab(tabs, orders, 'data');
    expect(first.created).toBe(true);
    tabs = patchWorkspaceBrowse(first.tabs, first.activeKey, {
      rules: [{ column: 'status', op: 'eq', values: ['open'] }],
      search: 'abc',
    });
    const openedAgain = openWorkspaceTab(tabs, orders, 'structure');
    expect(openedAgain.created).toBe(false);
    expect(openedAgain.tabs).toHaveLength(1);
    expect(openedAgain.tabs[0].browse.rules).toEqual([{ column: 'status', op: 'eq', values: ['open'] }]);
    expect(openedAgain.tabs[0].browse.search).toBe('abc');
    expect(openedAgain.tabs[0].innerTab).toBe('data');
  });

  it('closes active tab by selecting its neighbor and keeps inactive activeKey', () => {
    const tabs = [
      openWorkspaceTab([], table('a'), 'data').tabs[0],
      openWorkspaceTab([], table('b'), 'data').tabs[0],
      openWorkspaceTab([], table('c'), 'data').tabs[0],
    ];
    expect(closeWorkspaceTab(tabs, 'public.b', 'public.b')).toMatchObject({ activeKey: 'public.c' });
    expect(closeWorkspaceTab(tabs, 'public.c', 'public.c').activeKey).toBe('public.b');
    expect(closeWorkspaceTab(tabs, 'public.a', 'public.b')).toMatchObject({ activeKey: 'public.b' });
    expect(closeWorkspaceTab(tabs, 'public.b', 'public.b').tabs.map((tab) => tab.key)).toEqual([
      'public.a',
      'public.c',
    ]);
  });

  it('FK jump opens target with exact composite match and preserves source tab context for return', () => {
    const sourceItem = table('orders');
    const targetItem = table('customers');
    const sourceTabs = patchWorkspaceBrowse(openWorkspaceTab([], sourceItem, 'data').tabs, 'public.orders', {
      rules: [{ column: 'status', op: 'eq', values: ['open'] }],
      search: 'abc',
      where: 'total > 0',
    });
    const target = foreignKeyTarget(foreignKey(), { tenant_id: 7, customer_id: 'c-9' });
    expect(target).not.toBeNull();
    const jumped = applyForeignKeyNavigation(sourceTabs, 'public.orders', targetItem, target!.rules);
    expect(jumped.targetKey).toBe('public.customers');
    const source = jumped.tabs.find((tab) => tab.key === 'public.orders');
    expect(source?.browse.rules).toEqual([{ column: 'status', op: 'eq', values: ['open'] }]);
    expect(source?.browse.search).toBe('abc');
    const targetTab = jumped.tabs.find((tab) => tab.key === 'public.customers');
    expect(targetTab?.returnTo).toBe('public.orders');
    expect(targetTab?.innerTab).toBe('data');
    expect(targetTab?.browse).toEqual({
      rules: [
        { column: 'tenant_id', op: 'eq', values: ['7'] },
        { column: 'id', op: 'eq', values: ['c-9'] },
      ],
      join: 'and',
      sort: [],
      where: '',
      search: '',
    });
  });

  it('clears returnTo references when the source tab is closed', () => {
    const sourceTabs = openWorkspaceTab([], table('orders'), 'data').tabs;
    const jumped = applyForeignKeyNavigation(sourceTabs, 'public.orders', table('customers'), [
      { column: 'tenant_id', op: 'eq', values: ['1'] },
    ]);
    const closed = closeWorkspaceTab(jumped.tabs, 'public.orders', jumped.targetKey);
    expect(closed.tabs.find((tab) => tab.key === 'public.customers')?.returnTo).toBeUndefined();
    expect(closed.activeKey).toBe('public.customers');
  });

  it('keeps a self-reference and an existing target view in separate workspace tabs', () => {
    const page = table('nodes');
    const initial = patchWorkspaceBrowse(openWorkspaceTab([], page).tabs, 'public.nodes', { search: 'original' });
    const rule = [{ column: 'id', op: 'eq' as const, values: ['11'] }];
    const jumped = applyForeignKeyNavigation(initial, 'public.nodes', page, rule);
    expect(jumped.targetKey).not.toBe('public.nodes');
    expect(jumped.tabs[0]?.browse.search).toBe('original');
    expect(jumped.tabs[1]?.returnTo).toBe('public.nodes');
    expect(applyForeignKeyNavigation(jumped.tabs, 'public.nodes', page, rule).tabs).toHaveLength(2);
  });

  it('pinned / recent keys parse safely and toggle without duplicates', () => {
    expect(parseStoredTableKeys('["public.a","public.b"]')).toEqual(['public.a', 'public.b']);
    expect(parseStoredTableKeys('{bad')).toEqual([]);
    expect(parseStoredTableKeys(null)).toEqual([]);
    expect(togglePinnedTableKey(['public.a'], 'public.b')).toEqual(['public.a', 'public.b']);
    expect(togglePinnedTableKey(['public.a', 'public.b'], 'public.a')).toEqual(['public.b']);
    expect(pushRecentTableKey(['public.a', 'public.b'], 'public.b')).toEqual(['public.b', 'public.a']);
  });
});
