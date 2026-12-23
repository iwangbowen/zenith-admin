import {
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
  type DbAdminBrowseCriteria,
  type DbAdminBrowseRule,
  type DbAdminQueryHistoryItem,
  type DbAdminQueryResultColumn,
  type DbAdminRow,
} from '@zenith/shared/ops';
import { badRequest } from '@/mocks/utils/handlers';
import { mockDateTime } from '@/mocks/utils/date';
import { findTable, type MockTableDef } from './db-admin-demo-tables';
import { failWith, quoteSqlIdentifier, sqlStringLiteral } from './db-admin-demo-writes';

let historyId = 6;
export const queryHistory: DbAdminQueryHistoryItem[] = [
  {
    id: 1,
    sqlText: 'SELECT * FROM users LIMIT 50;',
    durationMs: 12,
    rowCount: 42,
    success: true,
    errorMessage: null,
    executedAt: mockDateTime(),
  },
  {
    id: 2,
    sqlText: 'SELECT count(*) FROM operation_logs;',
    durationMs: 8,
    rowCount: 1,
    success: true,
    errorMessage: null,
    executedAt: mockDateTime(),
  },
  {
    id: 3,
    sqlText: 'SELECT r.name, count(*) FROM roles r GROUP BY r.name;',
    durationMs: 21,
    rowCount: 4,
    success: true,
    errorMessage: null,
    executedAt: mockDateTime(),
  },
  {
    id: 4,
    sqlText: 'SELCT * FROM uxers;',
    durationMs: 3,
    rowCount: 0,
    success: false,
    errorMessage: 'syntax error at or near "SELCT"',
    executedAt: mockDateTime(),
  },
  {
    id: 5,
    sqlText: "SELECT * FROM menus WHERE type = 'menu';",
    durationMs: 15,
    rowCount: 9,
    success: true,
    errorMessage: null,
    executedAt: mockDateTime(),
  },
];

export function recordHistory(
  sqlText: string,
  durationMs: number,
  rowCount: number,
  success: boolean,
  errorMessage: string | null,
) {
  queryHistory.unshift({
    id: historyId++,
    sqlText,
    durationMs,
    rowCount,
    success,
    errorMessage,
    executedAt: mockDateTime(),
  });
  if (queryHistory.length > 200) queryHistory.pop();
}

// ─── 行筛选 / 搜索 / 排序 ────────────────────────────────────────────────────────
export function rawCellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function compareBrowseCells(left: string, right: string, type: string): number {
  if (/^(?:smallint|integer|bigint|int[248])$/.test(type) && /^[+-]?\d+$/.test(left) && /^[+-]?\d+$/.test(right)) {
    const a = BigInt(left);
    const b = BigInt(right);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (
    /^(?:numeric|decimal|real|double precision)\b/.test(type) &&
    Number.isFinite(Number(left)) &&
    Number.isFinite(Number(right))
  ) {
    return Number(left) - Number(right);
  }
  return left.localeCompare(right);
}

function matchBrowseRule(row: DbAdminRow, rule: DbAdminBrowseRule, type: string): boolean {
  const actual = rawCellText(row[rule.column]);
  if (rule.op === 'isnull') return actual === null;
  if (rule.op === 'notnull') return actual !== null;
  if (actual === null) return false;
  const first = rule.values[0] ?? '';
  const compare = (value: string) => compareBrowseCells(actual, value, type);
  switch (rule.op) {
    case 'eq':
      return compare(first) === 0;
    case 'neq':
      return compare(first) !== 0;
    case 'gt':
      return compare(first) > 0;
    case 'gte':
      return compare(first) >= 0;
    case 'lt':
      return compare(first) < 0;
    case 'lte':
      return compare(first) <= 0;
    case 'between':
      return compare(first) >= 0 && compare(rule.values[1] ?? '') <= 0;
    case 'in':
      return rule.values.some((value) => compare(value) === 0);
    case 'like':
      return actual.includes(first);
    case 'ilike':
      return actual.toLowerCase().includes(first.toLowerCase());
  }
}

export function browseRows(table: MockTableDef, criteria: DbAdminBrowseCriteria) {
  const columns = new Map(table.columns.map((column) => [column.name, column]));
  const filters = criteria.filters ?? [];
  const sort = [...(criteria.sort ?? [])];
  for (const column of table.columns) {
    if (column.isPrimaryKey && !sort.some((rule) => rule.column === column.name))
      sort.push({ column: column.name, dir: 'asc' });
  }
  const unknown = [...filters, ...sort].find((rule) => !columns.has(rule.column));
  if (unknown) failWith(badRequest(`列不存在：${unknown.column}`, { status: 400 }));
  const keyword = criteria.search?.trim().toLowerCase();
  const matches = (row: DbAdminRow) => {
    const passes = filters.map((rule) => matchBrowseRule(row, rule, columns.get(rule.column)!.dataType));
    const matchFilter = !passes.length || (criteria.join === 'or' ? passes.some(Boolean) : passes.every(Boolean));
    return (
      matchFilter &&
      (!keyword || Object.values(row).some((value) => rawCellText(value)?.toLowerCase().includes(keyword)))
    );
  };
  const rows = table.rows.filter(matches);
  rows.sort((left, right) => {
    for (const { column, dir } of sort) {
      const a = rawCellText(left[column]);
      const b = rawCellText(right[column]);
      if (a === null && b === null) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      const compared = compareBrowseCells(a, b, columns.get(column)!.dataType);
      if (compared) return dir === 'desc' ? -compared : compared;
    }
    return 0;
  });
  return rows;
}

export function browseSql(table: MockTableDef, criteria: DbAdminBrowseCriteria): string {
  const target = `${quoteSqlIdentifier(table.schema)}.${quoteSqlIdentifier(table.name)}`;
  const operators = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
  const conditions =
    criteria.filters?.map((rule) => {
      const field = quoteSqlIdentifier(rule.column);
      const values = rule.values.map(sqlStringLiteral);
      switch (rule.op) {
        case 'isnull':
          return `${field} IS NULL`;
        case 'notnull':
          return `${field} IS NOT NULL`;
        case 'between':
          return `${field} BETWEEN ${values[0]} AND ${values[1]}`;
        case 'in':
          return `${field} IN (${values.join(', ')})`;
        case 'like':
        case 'ilike':
          return `${field}::text ${rule.op.toUpperCase()} ${sqlStringLiteral('%' + (rule.values[0] ?? '') + '%')}`;
        default:
          return `${field} ${operators[rule.op]} ${values[0]}`;
      }
    }) ?? [];
  const where = conditions.length ? [`(${conditions.join(criteria.join === 'or' ? ' OR ' : ' AND ')})`] : [];
  if (criteria.search?.trim()) {
    const needle = sqlStringLiteral('%' + criteria.search.trim() + '%');
    where.push(
      `(${table.columns.map((column) => `${quoteSqlIdentifier(column.name)}::text ILIKE ${needle}`).join(' OR ')})`,
    );
  }
  const order = criteria.sort
    ?.map((rule) => `${quoteSqlIdentifier(rule.column)} ${rule.dir.toUpperCase()} NULLS LAST`)
    .join(', ');
  return `SELECT * FROM ${target}${where.length ? ' WHERE ' + where.join(' AND ') : ''}${order ? ' ORDER BY ' + order : ''} LIMIT 500;`;
}

export function applyRowsQuery(
  t: MockTableDef,
  params: { orderBy?: string; orderDir?: string; filtersStr?: string; search?: string },
): DbAdminRow[] {
  let rows = [...t.rows];
  const { orderBy, orderDir, filtersStr, search } = params;

  if (filtersStr) {
    try {
      const filters = JSON.parse(filtersStr) as Record<string, string>;
      for (const [colName, raw] of Object.entries(filters)) {
        const { op, value: val } = parseDbAdminColumnFilter(raw);
        const range = op === 'between' ? parseDbAdminFilterRange(val) : null;
        rows = rows.filter((r) => {
          const cell = r[colName];
          const cellText = rawCellText(cell);
          switch (op) {
            case 'eq':
              return cellText !== null && cellText === val;
            case 'neq':
              return cellText !== null && cellText !== val;
            case 'gt':
              return cell != null && Number(cell) > Number(val);
            case 'gte':
              return cell != null && Number(cell) >= Number(val);
            case 'lt':
              return cell != null && Number(cell) < Number(val);
            case 'lte':
              return cell != null && Number(cell) <= Number(val);
            case 'like':
              return cellText !== null && cellText.includes(val);
            case 'between':
              return cellText !== null && range !== null && cellText >= range[0] && cellText <= range[1];
            case 'isnull':
              return cell == null;
            case 'notnull':
              return cell != null;
            default:
              return cellText !== null && cellText.toLowerCase().includes(val.toLowerCase());
          }
        });
      }
    } catch {
      /* ignore */
    }
  }

  if (search && search.trim()) {
    const kw = search.trim().toLowerCase();
    rows = rows.filter((r) => Object.values(r).some((v) => rawCellText(v)?.toLowerCase().includes(kw) ?? false));
  }

  if (orderBy) {
    const dir = orderDir === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const av = a[orderBy];
      const bv = b[orderBy];
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }
  return rows;
}

// ─── 查询执行（简单 SELECT 解析） ────────────────────────────────────────────────
export function runMockQuery(sqlText: string): {
  columns: DbAdminQueryResultColumn[];
  rows: DbAdminRow[];
  durationMs: number;
  paginatable: boolean;
} {
  const durationMs = 5 + Math.floor(Math.random() * 30);
  const lower = sqlText.toLowerCase();
  const fromMatch = /from\s+("?public"?\.)?"?([a-z_][a-z0-9_]*)"?/i.exec(sqlText);
  const tableName = fromMatch?.[2];
  const t = tableName ? findTable('public', tableName) : undefined;

  if (/count\s*\(\s*\*\s*\)/i.test(lower) && t) {
    return {
      columns: [{ name: 'count', dataType: 'int8' }],
      rows: [{ count: t.rows.length }],
      durationMs,
      paginatable: false,
    };
  }

  if (t) {
    const limitMatch = /limit\s+(\d+)/i.exec(lower);
    const rows = limitMatch ? t.rows.slice(0, Number(limitMatch[1])) : [...t.rows];
    return {
      columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType.split(' ')[0] })),
      rows,
      durationMs,
      paginatable: /^\s*(select|with)\b/i.test(sqlText) && !/;/.test(sqlText.trim().replace(/;\s*$/, '')),
    };
  }

  // 兜底：返回一行示意结果
  return {
    columns: [{ name: 'result', dataType: 'text' }],
    rows: [{ result: 'Demo 模式：仅支持对内置示例表的简单 SELECT 查询' }],
    durationMs,
    paginatable: false,
  };
}
