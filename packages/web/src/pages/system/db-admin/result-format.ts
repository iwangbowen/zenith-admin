/** 查询结果集格式化工具：用于「复制为 JSON / Markdown」等导出场景。 */
import type { DbAdminQueryResult } from '@zenith/shared/ops';

export interface ResultScopeDescription {
  /** 当前页（服务端分页）或当前返回结果（非分页）的行数说明 */
  currentPageLabel: string;
  /** 全部结果说明；非分页截断时同时标出当前仅显示的行数 */
  allResultsLabel: string;
  /** 是否截断 */
  truncatedLabel: string;
  /** 导出范围标题 */
  exportScopeLabel: string;
  /** 导出范围补充说明 */
  exportScopeNote: string;
}

/** 结果范围说明：统一 UI 中的当前页 / 全部结果 / 截断状态与导出范围文案 */
export function describeResultScope(result: DbAdminQueryResult | null): ResultScopeDescription | null {
  if (!result) return null;
  const shownRows = result.rows.length;
  if (result.paginated) {
    const page = result.page ?? 1;
    const total = result.total ?? 0;
    const pageSize = result.pageSize ?? shownRows;
    const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(total / pageSize)) : 1;
    return {
      currentPageLabel: `当前页 ${page} / ${totalPages}：${shownRows.toLocaleString()} 行`,
      allResultsLabel: `全部结果：共 ${total.toLocaleString()} 行`,
      truncatedLabel: result.truncated ? '已截断' : '未截断',
      exportScopeLabel: '导出范围：全部结果',
      exportScopeNote: '基于上次成功执行的 SQL 重新执行，不受当前页限制',
    };
  }
  if (result.truncated) {
    return {
      currentPageLabel: `当前结果：${shownRows.toLocaleString()} 行`,
      allResultsLabel: `全部结果：${result.rowCount.toLocaleString()} 行（当前仅显示前 ${shownRows.toLocaleString()} 行）`,
      truncatedLabel: '已截断',
      exportScopeLabel: '导出范围：全部结果',
      exportScopeNote: '基于上次成功执行的 SQL 重新执行，不受当前截断限制',
    };
  }
  return {
    currentPageLabel: `当前结果：${shownRows.toLocaleString()} 行`,
    allResultsLabel: `全部结果：${result.rowCount.toLocaleString()} 行`,
    truncatedLabel: '未截断',
    exportScopeLabel: '导出范围：全部结果',
    exportScopeNote: '基于上次成功执行的 SQL 重新执行，不受当前页限制',
  };
}

function cellToString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** 将结果行序列化为格式化 JSON 字符串 */
export function rowsToJson(rows: Array<Record<string, unknown>>): string {
  const clean = rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if (!k.startsWith('__')) out[k] = v;
    }
    return out;
  });
  return JSON.stringify(clean, null, 2);
}

/** 将结果集转为 Markdown 表格 */
export function rowsToMarkdown(
  columns: Array<{ name: string }>,
  rows: Array<Record<string, unknown>>,
): string {
  const names = columns.map((c) => c.name);
  if (names.length === 0) return '';
  const escapeCell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
  const header = `| ${names.join(' | ')} |`;
  const divider = `| ${names.map(() => '---').join(' | ')} |`;
  const body = rows
    .map((r) => `| ${names.map((n) => escapeCell(cellToString(r[n]))).join(' | ')} |`)
    .join('\n');
  return [header, divider, body].filter(Boolean).join('\n');
}

/** 将结果集转为 CSV（含 BOM，可被 Excel 正确识别） */
export function rowsToCsv(
  columns: Array<{ name: string }>,
  rows: Array<Record<string, unknown>>,
): string {
  const names = columns.map((c) => c.name);
  const escape = (v: unknown): string => {
    const s = cellToString(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const header = names.map(escape).join(',');
  const body = rows.map((r) => names.map((n) => escape(r[n])).join(',')).join('\n');
  return `\uFEFF${header}\n${body}`;
}
