import type {
  ReportPrintBorder,
  ReportPrintCell,
  ReportPrintDatasetBinding,
  ReportPrintGrid,
  ReportPrintMerge,
  ReportPrintPageConfig,
  ReportPrintRowRange,
} from './contracts';
import type { ReportPrintDatasetRows, ReportPrintRenderOptions } from './types';
import { isPlainObject } from '../core/json';

export type Row = Record<string, unknown>;

const AGG_RE = /^(SUM|COUNT|AVG|MAX|MIN)\(\s*([\w.]+)\s*\)$/i;

const GROUP_AGG_RE = /^GROUP_(SUM|COUNT|AVG|MAX|MIN)\(\s*([\w.]+)\s*\)$/i;

const PAGE_AGG_RE = /^PAGE_(SUM|COUNT|AVG|MAX|MIN)\(\s*([\w.]+)\s*\)$/i;

const QRCODE_RE = /^QRCODE\(\s*([\w.]+)\s*\)$/i;

const BARCODE_RE = /^(?:CODE128|BARCODE)\(\s*([\w.]+)\s*\)$/i;

const EXPR_RE = /([#$])\{([^}]+)\}/g;

export const MM_TO_PX = 96 / 25.4;

export const DEFAULT_ROW_HEIGHT = 24;

export const PAPER_SIZE_MM: Record<NonNullable<ReportPrintPageConfig['paper']>, [number, number]> = {
  A4: [210, 297],
  A3: [297, 420],
  A5: [148, 210],
  Letter: [216, 279],
};

export interface TokenContext {
  row: Row | null;
  rows: Row[];
  groupRows: Row[];
  pageRows: Row[];
  params: Record<string, unknown>;
  paramNames: Set<string>;
  datasetKey?: string;
}

interface SpecialToken {
  kind: 'qrcode' | 'barcode';
  value: string;
}

export interface RenderedGridState {
  grid: ReportPrintGrid;
  rowDetails: Row[][];
  templateRowToOutputRows: number[][];
}

export interface DatasetContext {
  rows: ReportPrintDatasetRows;
  bindings: Map<string, ReportPrintDatasetBinding>;
  joinIndexes: Map<string, Map<unknown, Row[]>>;
}

export class ReportPrintValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ReportPrintValidationError';
    this.code = code;
  }
}

export function isPrintCellCoveredByMerge(row: number, col: number, merges: ReportPrintMerge[]): boolean {
  return merges.some(
    (merge) =>
      row >= merge.row &&
      row < merge.row + merge.rowSpan &&
      col >= merge.col &&
      col < merge.col + merge.colSpan &&
      !(row === merge.row && col === merge.col),
  );
}

export function findPrintMerge(row: number, col: number, merges: ReportPrintMerge[]): ReportPrintMerge | undefined {
  return merges.find((merge) => merge.row === row && merge.col === col);
}

export function getValue(source: unknown, path: string): unknown {
  if (!path) return source;
  return path.split('.').reduce<unknown>((current, key) => (isPlainObject(current) ? current[key] : undefined), source);
}

export function normalizeDatasetKey(key: string | null | undefined): string {
  return key?.trim().toLowerCase() || 'main';
}

export function buildDatasetContext(mainRows: Row[], options?: ReportPrintRenderOptions): DatasetContext {
  const rows: ReportPrintDatasetRows = { main: mainRows };
  for (const [key, value] of Object.entries(options?.datasets ?? {})) {
    rows[normalizeDatasetKey(key)] = Array.isArray(value) ? value : [];
  }
  const bindings = new Map<string, ReportPrintDatasetBinding>();
  for (const binding of options?.bindings ?? []) bindings.set(normalizeDatasetKey(binding.key), binding);
  return { rows, bindings, joinIndexes: new Map() };
}

export function rowsForDataset(
  datasetContext: DatasetContext,
  key: string | null | undefined,
  ctx?: TokenContext,
): Row[] {
  const normalizedKey = normalizeDatasetKey(key);
  const rows = datasetContext.rows[normalizedKey] ?? [];
  const binding = datasetContext.bindings.get(normalizedKey);
  if (!binding?.parentKey || !binding.parentField || !binding.childField || !ctx?.row) return rows;
  if (normalizeDatasetKey(binding.parentKey) !== normalizeDatasetKey(ctx.datasetKey)) return rows;
  const parentValue = getValue(ctx.row, binding.parentField);
  let index = datasetContext.joinIndexes.get(normalizedKey);
  if (!index) {
    index = new Map();
    for (const row of rows) {
      const value = getValue(row, binding.childField);
      const matches = index.get(value);
      if (matches) matches.push(row);
      else index.set(value, [row]);
    }
    datasetContext.joinIndexes.set(normalizedKey, index);
  }
  return index.get(parentValue) ?? [];
}

function contextForCell(cell: ReportPrintCell, ctx: TokenContext, datasetContext?: DatasetContext): TokenContext {
  if (!cell.datasetKey || !datasetContext) return ctx;
  const key = normalizeDatasetKey(cell.datasetKey);
  if (key === normalizeDatasetKey(ctx.datasetKey)) return ctx;
  const rows = rowsForDataset(datasetContext, key, ctx);
  return {
    ...ctx,
    datasetKey: key,
    row: rows[0] ?? null,
    rows,
    groupRows: rows,
    pageRows: rows,
  };
}

function toNum(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function aggregate(rows: Row[], fn: string, field: string): number {
  const op = fn.toUpperCase();
  if (op === 'COUNT') return rows.length;
  const nums = rows.map((row) => toNum(getValue(row, field)));
  if (nums.length === 0) return 0;
  switch (op) {
    case 'SUM':
      return nums.reduce((a, b) => a + b, 0);
    case 'AVG':
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'MAX':
      return Math.max(...nums);
    case 'MIN':
      return Math.min(...nums);
    default:
      return 0;
  }
}

export function normalizeRange(
  range: ReportPrintRowRange | null | undefined,
  maxRows: number,
): ReportPrintRowRange | null {
  if (!range) return null;
  const start = Math.max(0, Math.min(maxRows - 1, range.start));
  const end = Math.max(start, Math.min(maxRows - 1, range.end));
  return { start, end };
}

export function rangeContains(range: ReportPrintRowRange | null | undefined, row: number): boolean {
  return !!range && row >= range.start && row <= range.end;
}

export function rowHeight(grid: ReportPrintGrid, row: number): number {
  return grid.rowHeights?.[row] ?? DEFAULT_ROW_HEIGHT;
}

function getBorderStyle(border: boolean | ReportPrintBorder | undefined): ReportPrintBorder | undefined {
  if (!border) return undefined;
  if (border === true) {
    return {
      top: { style: 'thin', color: '#111827' },
      right: { style: 'thin', color: '#111827' },
      bottom: { style: 'thin', color: '#111827' },
      left: { style: 'thin', color: '#111827' },
    };
  }
  return border;
}

function resolveToken(marker: '#' | '$', expr: string, ctx: TokenContext): unknown {
  const name = expr.trim();
  const groupAgg = GROUP_AGG_RE.exec(name);
  if (groupAgg) return aggregate(ctx.groupRows, groupAgg[1], groupAgg[2]);
  const pageAgg = PAGE_AGG_RE.exec(name);
  if (pageAgg) return aggregate(ctx.pageRows, pageAgg[1], pageAgg[2]);
  const agg = AGG_RE.exec(name);
  if (agg) return aggregate(ctx.rows, agg[1], agg[2]);
  if (ctx.paramNames.has(name)) return ctx.params[name] ?? '';

  const qr = QRCODE_RE.exec(name);
  if (qr) return { kind: 'qrcode', value: String(getValue(ctx.row, qr[1]) ?? '') } satisfies SpecialToken;
  const barcode = BARCODE_RE.exec(name);
  if (barcode) return { kind: 'barcode', value: String(getValue(ctx.row, barcode[1]) ?? '') } satisfies SpecialToken;

  const target = marker === '#' ? (ctx.row ?? ctx.groupRows[0] ?? ctx.pageRows[0] ?? ctx.rows[0] ?? null) : ctx.row;
  return target ? (getValue(target, name) ?? '') : '';
}

export function hasDetailField(v: unknown, paramNames: Set<string>): boolean {
  if (typeof v !== 'string') return false;
  EXPR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPR_RE.exec(v)) !== null) {
    if (match[1] !== '$') continue;
    const name = match[2].trim();
    if (AGG_RE.test(name) || GROUP_AGG_RE.test(name) || PAGE_AGG_RE.test(name)) continue;
    if (QRCODE_RE.test(name) || BARCODE_RE.test(name)) return true;
    if (paramNames.has(name)) continue;
    return true;
  }
  return false;
}

function substituteText(
  text: string,
  ctx: TokenContext,
  fallbackMarker: '#' | '$' | null = null,
): string | number | boolean | SpecialToken | null {
  const trimmed = text.trim();
  const whole = /^([#$])\{([^}]+)\}$/.exec(trimmed);
  if (whole) {
    const resolved = resolveToken(whole[1] as '#' | '$', whole[2], ctx);
    if (typeof resolved === 'number' || typeof resolved === 'boolean') return resolved;
    if (resolved && typeof resolved === 'object' && 'kind' in resolved) return resolved as SpecialToken;
    return resolved == null ? '' : String(resolved);
  }
  if (fallbackMarker) {
    const resolved = resolveToken(fallbackMarker, text, ctx);
    return resolved == null ? '' : String(resolved);
  }
  EXPR_RE.lastIndex = 0;
  return text.replace(EXPR_RE, (_full, marker: string, expr: string) => {
    const resolved = resolveToken(marker as '#' | '$', expr, ctx);
    if (resolved && typeof resolved === 'object' && 'kind' in resolved) return (resolved as SpecialToken).value;
    return resolved == null ? '' : String(resolved);
  });
}

export function substituteCell(
  cell: ReportPrintCell,
  ctx: TokenContext,
  datasetContext?: DatasetContext,
): ReportPrintCell {
  const effectiveCtx = contextForCell(cell, ctx, datasetContext);
  const next: ReportPrintCell = {
    ...cell,
    ...(cell.s ? { s: { ...cell.s, ...(cell.s.border ? { border: getBorderStyle(cell.s.border) } : {}) } } : {}),
    ...(cell.image ? { image: { ...cell.image } } : {}),
  };

  if (next.formula) {
    const formula = next.formula.startsWith('=') ? next.formula.slice(1) : next.formula;
    EXPR_RE.lastIndex = 0;
    next.formula = `=${formula.replace(EXPR_RE, (_full, marker: string, expr: string) => {
      const resolved = resolveToken(marker as '#' | '$', expr, effectiveCtx);
      if (resolved && typeof resolved === 'object' && 'kind' in resolved) return (resolved as SpecialToken).value;
      return resolved == null ? '' : String(resolved);
    })}`;
    next.kind = next.kind ?? 'formula';
  }
  if (next.image?.src) next.image.src = String(substituteText(next.image.src, effectiveCtx));
  if (typeof next.v !== 'string') return next;

  const substituted = substituteText(next.v, effectiveCtx);
  if (substituted && typeof substituted === 'object' && 'kind' in substituted) {
    next.kind = substituted.kind;
    next.v = substituted.value;
    return next;
  }
  next.v = substituted as string | number | boolean | null;
  if (!next.kind) next.kind = next.formula ? 'formula' : 'text';
  return next;
}

export function buildCellsByRow(grid: ReportPrintGrid): Map<number, ReportPrintCell[]> {
  const map = new Map<number, ReportPrintCell[]>();
  for (const cell of grid.cells ?? []) {
    if (!map.has(cell.row)) map.set(cell.row, []);
    map.get(cell.row)!.push(cell);
  }
  return map;
}

export function cloneCellStyle(cell: ReportPrintCell | undefined): ReportPrintCell['s'] {
  if (!cell?.s) return undefined;
  return {
    ...cell.s,
    ...(cell.s.border && typeof cell.s.border === 'object'
      ? {
          border: {
            ...(cell.s.border.top ? { top: { ...cell.s.border.top } } : {}),
            ...(cell.s.border.right ? { right: { ...cell.s.border.right } } : {}),
            ...(cell.s.border.bottom ? { bottom: { ...cell.s.border.bottom } } : {}),
            ...(cell.s.border.left ? { left: { ...cell.s.border.left } } : {}),
          },
        }
      : {}),
  };
}
