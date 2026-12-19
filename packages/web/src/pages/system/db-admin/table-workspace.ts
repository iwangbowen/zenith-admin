import {
  DB_ADMIN_FILTER_OPERATOR_LABELS,
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
  type DbAdminBrowseCriteria,
  type DbAdminBrowseRule,
  type DbAdminBrowseSort,
  type DbAdminForeignKey,
  type DbAdminTableItem,
} from '@zenith/shared/ops';
import { closeTabs, type CloseTabsResult, type TabCloseTarget } from '@/utils/tab-list';

export const TABLE_BROWSE_PAGE_SIZES = [20, 50, 100, 200] as const;
export const SCROLL_BATCH_SIZE = 200;
export const SCROLL_ROW_LIMIT = 5000;

export type BrowseJoin = 'and' | 'or';
export type TableRowsView = 'scroll' | 'pagination';
export type TableInnerTab = 'structure' | 'data' | 'indexes' | 'foreignKeys';

export const TABLE_INNER_TABS: readonly TableInnerTab[] = ['structure', 'data', 'indexes', 'foreignKeys'];

/** 表工作台每个标签页保留的筛选 / 排序 / 搜索条件（仅内存会话） */
export interface TableBrowseState {
  rules: DbAdminBrowseRule[];
  join: BrowseJoin;
  sort: DbAdminBrowseSort[];
  where: string;
  search: string;
}

/** TableFilterSheet 提交的草稿形状 */
export interface TableFilterDraft {
  filters: DbAdminBrowseRule[];
  join: BrowseJoin;
  sort: DbAdminBrowseSort[];
  where: string;
}

export interface WorkspaceTableTab {
  key: string;
  item: DbAdminTableItem;
  innerTab: TableInnerTab;
  view: TableRowsView;
  searchInput: string;
  browse: TableBrowseState;
  /** 外键跳转来源表标签 key，用于返回来源并保留来源上下文 */
  returnTo?: string;
  reference?: { sourceKey: string; rules: DbAdminBrowseRule[] };
}

const RULE_OP_LABELS: Record<DbAdminBrowseRule['op'], string> = {
  ...DB_ADMIN_FILTER_OPERATOR_LABELS,
  in: '在列表中',
};

export function tableKey(schema: string, name: string): string {
  return `${schema}.${name}`;
}

export function createEmptyBrowseState(): TableBrowseState {
  return { rules: [], join: 'and', sort: [], where: '', search: '' };
}

export function browseRuleNeedsValue(op: DbAdminBrowseRule['op']): boolean {
  return op !== 'isnull' && op !== 'notnull';
}

/** 规范化浏览条件：空条件省略，数组复制为独立对象，搜索 / WHERE 去首尾空白 */
export function createBrowseCriteria(input: {
  rules: readonly DbAdminBrowseRule[];
  join: BrowseJoin;
  sort: readonly DbAdminBrowseSort[];
  search: string;
  where: string;
}): DbAdminBrowseCriteria {
  const filters = input.rules.map((rule) => ({
    column: rule.column,
    op: rule.op,
    values: [...rule.values],
  }));
  const criteria: DbAdminBrowseCriteria = {};
  if (filters.length > 0) {
    criteria.filters = filters;
    criteria.join = input.join;
  }
  if (input.sort.length > 0) {
    criteria.sort = input.sort.map(({ column, dir }) => ({ column, dir }));
  }
  const search = input.search.trim();
  if (search) criteria.search = search;
  const where = input.where.trim();
  if (where) criteria.where = where;
  return criteria;
}

export function createCriteriaFromDraft(draft: TableFilterDraft, search: string): DbAdminBrowseCriteria {
  return createBrowseCriteria({
    rules: draft.filters,
    join: draft.join,
    sort: draft.sort,
    search,
    where: draft.where,
  });
}

export type TableBrowseMode = 'page' | 'scroll';

export interface TableBrowseBodyOptions {
  mode?: TableBrowseMode;
  cursor?: string;
}

export type TableBrowseBody = DbAdminBrowseCriteria & {
  page: number;
  pageSize: number;
  mode?: TableBrowseMode;
  cursor?: string;
};

export function buildTableBrowseBody(
  criteria: DbAdminBrowseCriteria,
  page: number,
  pageSize: number,
  options?: TableBrowseBodyOptions,
): TableBrowseBody {
  return {
    ...criteria,
    page,
    pageSize,
    ...(options?.mode ? { mode: options.mode } : {}),
    ...(options?.cursor ? { cursor: options.cursor } : {}),
  };
}

/** 条件变化检测用的稳定 key（不随对象属性顺序变化） */
export function browseCriteriaKey(criteria: DbAdminBrowseCriteria): string {
  return JSON.stringify([
    (criteria.filters ?? []).map((rule) => [rule.column, rule.op, ...rule.values]),
    criteria.filters?.length ? criteria.join ?? 'and' : '',
    (criteria.sort ?? []).map((item) => [item.column, item.dir]),
    criteria.search ?? '',
    criteria.where ?? '',
  ]);
}

export function ruleFromLegacyFilter(column: string, encoded: string): DbAdminBrowseRule | null {
  const { op, value } = parseDbAdminColumnFilter(encoded);
  if (op === 'between') {
    const range = parseDbAdminFilterRange(value);
    if (!range) return null;
    return { column, op: 'between', values: [range[0], range[1]] };
  }
  if (!browseRuleNeedsValue(op)) return { column, op, values: [] };
  const trimmed = value.trim();
  if (!trimmed) return null;
  return { column, op, values: [trimmed] };
}

/** 将规则回译为列头漏斗兼容的旧 op|value；多条件 / in 等无法单值表达时不显示 */
export function encodedFromRules(rules: readonly DbAdminBrowseRule[], column: string): string {
  const matching = rules.filter((rule) => rule.column === column);
  if (matching.length !== 1) return '';
  const rule = matching[0];
  if (rule.op === 'in') return '';
  if (!browseRuleNeedsValue(rule.op)) return `${rule.op}|`;
  if (rule.op === 'between') {
    if (rule.values.length < 2) return '';
    return `${rule.op}|${JSON.stringify([rule.values[0], rule.values[1]])}`;
  }
  const value = rule.values[0] ?? '';
  return value ? `${rule.op}|${value}` : '';
}

export function replaceColumnRules(
  rules: readonly DbAdminBrowseRule[],
  column: string,
  rule: DbAdminBrowseRule | null,
): DbAdminBrowseRule[] {
  const rest = rules.filter((item) => item.column !== column);
  return rule ? [...rest, { ...rule, values: [...rule.values] }] : rest;
}

export function rulesFromLegacyFilters(filters: Record<string, string>): DbAdminBrowseRule[] {
  const rules: DbAdminBrowseRule[] = [];
  for (const [column, encoded] of Object.entries(filters)) {
    const rule = ruleFromLegacyFilter(column, encoded);
    if (rule) rules.push(rule);
  }
  return rules;
}

export function browseRuleLabel(rule: DbAdminBrowseRule): string {
  let operand = '';
  if (rule.op === 'between') operand = rule.values.join(' 至 ');
  else if (rule.op === 'in') operand = `(${rule.values.join(', ')})`;
  else if (browseRuleNeedsValue(rule.op)) operand = rule.values.join(', ');
  return [rule.column, RULE_OP_LABELS[rule.op], operand].filter(Boolean).join(' ');
}

export function browseSortLabel(sort: DbAdminBrowseSort): string {
  return `${sort.column} ${sort.dir === 'asc' ? '升序' : '降序'}`;
}

function searchableValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/** 在已加载行中查找：不改变查询条件，返回命中行下标（大小写不敏感） */
export function findLoadedRowMatches(rows: readonly Record<string, unknown>[], query: string): number[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const matches: number[] = [];
  rows.forEach((row, index) => {
    const hit = Object.entries(row).some(
      ([column, value]) => !column.startsWith('__') && searchableValue(value).toLocaleLowerCase().includes(needle),
    );
    if (hit) matches.push(index);
  });
  return matches;
}

export function nextFindIndex(total: number, current: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  return ((current + delta) % total + total) % total;
}

export function serializeBrowseFilterValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

export interface ForeignKeyTarget {
  schema: string;
  table: string;
  rules: DbAdminBrowseRule[];
}

/** 复合外键：任一本地键值为 NULL / undefined 时没有引用目标，禁止跳转 */
export function foreignKeyTarget(
  fk: Pick<DbAdminForeignKey, 'columns' | 'referencedColumns' | 'referencedSchema' | 'referencedTable'>,
  row: Record<string, unknown>,
): ForeignKeyTarget | null {
  if (fk.columns.length === 0 || fk.columns.length !== fk.referencedColumns.length) return null;
  const values = fk.columns.map((column) => row[column]);
  if (values.some((value) => value === null || value === undefined)) return null;
  return {
    schema: fk.referencedSchema,
    table: fk.referencedTable,
    rules: fk.referencedColumns.map((column, index) => ({
      column,
      op: 'eq',
      values: [serializeBrowseFilterValue(values[index])],
    })),
  };
}

export function isForeignKeyResolvable(
  fk: Pick<DbAdminForeignKey, 'columns' | 'referencedColumns' | 'referencedSchema' | 'referencedTable'>,
  row: Record<string, unknown>,
): boolean {
  return foreignKeyTarget(fk, row) !== null;
}

export function createWorkspaceTab(
  item: DbAdminTableItem,
  innerTab: TableInnerTab = 'data',
): WorkspaceTableTab {
  return {
    key: tableKey(item.schema, item.name),
    item,
    innerTab,
    view: 'scroll',
    searchInput: '',
    browse: createEmptyBrowseState(),
  };
}

/** 打开表标签：同表复用已有标签并保留其条件 / 滚动 / 草稿上下文 */
export function openWorkspaceTab(
  tabs: readonly WorkspaceTableTab[],
  item: DbAdminTableItem,
  innerTab: TableInnerTab = 'data',
  options?: { overrideInnerTab?: boolean },
): { tabs: WorkspaceTableTab[]; activeKey: string; created: boolean } {
  const key = tableKey(item.schema, item.name);
  const existing = tabs.find((tab) => tab.key === key);
  if (existing) {
    return {
      tabs: tabs.map((tab) => (
        tab.key === key
          ? { ...tab, item, innerTab: options?.overrideInnerTab ? innerTab : tab.innerTab }
          : tab
      )),
      activeKey: key,
      created: false,
    };
  }
  return {
    tabs: [...tabs, createWorkspaceTab(item, innerTab)],
    activeKey: key,
    created: true,
  };
}

export function patchWorkspaceTab(
  tabs: readonly WorkspaceTableTab[],
  key: string,
  patch: Partial<WorkspaceTableTab>,
): WorkspaceTableTab[] {
  return tabs.map((tab) => (tab.key === key ? { ...tab, ...patch } : tab));
}

export function patchWorkspaceBrowse(
  tabs: readonly WorkspaceTableTab[],
  key: string,
  patch: Partial<TableBrowseState>,
): WorkspaceTableTab[] {
  return tabs.map((tab) => (
    tab.key === key ? { ...tab, browse: { ...tab.browse, ...patch } } : tab
  ));
}

export function closeWorkspaceTabs(
  tabs: readonly WorkspaceTableTab[],
  activeKey: string | null,
  target: TabCloseTarget<string>,
  isClosable?: (tab: WorkspaceTableTab) => boolean,
): CloseTabsResult<WorkspaceTableTab, string> {
  const result = closeTabs(tabs, activeKey, target, {
    keyOf: (tab) => tab.key,
    isClosable,
  });
  if (result.removed.length === 0) return result;
  const removedKeys = new Set(result.removed.map((tab) => tab.key));
  const nextTabs = result.tabs.map((tab) => (
    tab.returnTo && removedKeys.has(tab.returnTo) ? { ...tab, returnTo: undefined } : tab
  ));
  return { tabs: nextTabs, activeKey: result.activeKey, removed: result.removed };
}

export function closeWorkspaceTab(
  tabs: readonly WorkspaceTableTab[],
  key: string,
  activeKey: string | null,
): { tabs: WorkspaceTableTab[]; activeKey: string | null } {
  const result = closeWorkspaceTabs(tabs, activeKey, { scope: 'one', key });
  if (result.removed.length === 0) return { tabs: [...tabs], activeKey };
  return { tabs: result.tabs, activeKey: result.activeKey };
}

/** 外键跳转：打开带完整外键条件的视图，已有表工作台的内容留在原标签中。 */
export function applyForeignKeyNavigation(
  tabs: readonly WorkspaceTableTab[],
  sourceKey: string,
  targetItem: DbAdminTableItem,
  rules: readonly DbAdminBrowseRule[],
): { tabs: WorkspaceTableTab[]; targetKey: string } {
  const base = createWorkspaceTab(targetItem);
  const existing = tabs.find((tab) => tab.key === base.key);
  const referenceKey = JSON.stringify(rules);
  const matching = tabs.find((tab) => tab.item.schema === targetItem.schema && tab.item.name === targetItem.name
    && tab.reference?.sourceKey === sourceKey && JSON.stringify(tab.reference.rules) === referenceKey);
  if (matching) {
    return { tabs: patchWorkspaceTab(tabs, matching.key, { returnTo: sourceKey }), targetKey: matching.key };
  }
  let targetKey = base.key;
  if (existing) {
    let index = 1;
    while (tabs.some((tab) => tab.key === `${base.key}:fk:${index}`)) index += 1;
    targetKey = `${base.key}:fk:${index}`;
  }
  const filters = rules.map((rule) => ({ ...rule, values: [...rule.values] }));
  const target: WorkspaceTableTab = {
    ...base,
    key: targetKey,
    browse: { ...base.browse, rules: filters },
    reference: { sourceKey, rules: filters },
    returnTo: sourceKey,
  };
  return {
    tabs: tabs.some((tab) => tab.key === targetKey) ? [...tabs] : [...tabs, target],
    targetKey,
  };
}

export function parseStoredTableKeys(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

export function togglePinnedTableKey(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key];
}

export function pushRecentTableKey(keys: readonly string[], key: string, limit = 8): string[] {
  return [key, ...keys.filter((item) => item !== key)].slice(0, limit);
}
