/* oxlint-disable react/only-export-components -- 纯助手与 EmptyHint 同文件（无缓存副作用） */
import type { CSSProperties } from 'react';
import type { ReportConditionalFormat, ReportResultField, ReportWidgetOptions } from '@zenith/shared/report';

/** 报表组件渲染工具：数值格式化、排序限制、条件格式与模板解析（原 WidgetRenderer.tsx 内嵌）。 */
// ─── 工具 ────────────────────────────────────────────────────────────────────
export function toNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function fmtNumber(v: number, decimals?: number, prefix?: string, unit?: string): string {
  const s = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals ?? 0,
    maximumFractionDigits: decimals ?? 2,
  }).format(v);
  return `${prefix ?? ''}${s}${unit ?? ''}`;
}

export function sortAndLimit(rows: Record<string, unknown>[], o: ReportWidgetOptions): Record<string, unknown>[] {
  let out = rows;
  if (o.sortField) {
    const f = o.sortField;
    const dir = o.sortOrder === 'asc' ? 1 : -1;
    out = [...rows].sort((a, b) => (toNumber(a[f]) - toNumber(b[f])) * dir);
  }
  if (o.topN && o.topN > 0) out = out.slice(0, o.topN);
  return out;
}

function matchCondition(value: number, cf: ReportConditionalFormat): boolean {
  switch (cf.op) {
    case 'gte':
      return value >= cf.value;
    case 'lte':
      return value <= cf.value;
    case 'gt':
      return value > cf.value;
    case 'lt':
      return value < cf.value;
    case 'eq':
      return value === cf.value;
    case 'neq':
      return value !== cf.value;
    case 'between':
      return value >= cf.value && value <= (cf.value2 ?? cf.value);
    default:
      return false;
  }
}

export function cellStyle(
  field: string,
  value: unknown,
  formats?: ReportConditionalFormat[],
): CSSProperties | undefined {
  if (!formats?.length || typeof value !== 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    value = n;
  }
  for (const cf of formats ?? []) {
    if (cf.field === field && matchCondition(value as number, cf)) {
      return { color: cf.color, background: cf.background };
    }
  }
  return undefined;
}

export function EmptyHint({ text }: { readonly text: string }) {
  return <div className="report-widget-empty">{text}</div>;
}

export function applyChartTooltipFormatter(
  spec: Record<string, unknown>,
  fields: Map<string, ReportResultField>,
  formatValue: (field: Pick<ReportResultField, 'format'> | null | undefined, value: unknown) => string,
  categoryField?: string,
  valueFields?: string[],
) {
  const values = (valueFields ?? []).filter(Boolean);
  return {
    ...spec,
    tooltip: {
      visible: true,
      formatter: (datum: Record<string, unknown>) => {
        const titleField = categoryField ? fields.get(categoryField) : null;
        return {
          title: categoryField ? formatValue(titleField, datum?.[categoryField]) : undefined,
          content: values.map((fieldName) => ({
            key: fields.get(fieldName)?.label ?? fieldName,
            value: formatValue(fields.get(fieldName), datum?.[fieldName]),
          })),
        };
      },
    },
  };
}

export function resolveTemplate(value: unknown, filterValues?: Record<string, unknown>): string {
  return String(value ?? '').replace(/\$\{(\w+)\}/g, (_, k) => String(filterValues?.[k] ?? ''));
}

export const registeredMapNames = new Set<string>();
