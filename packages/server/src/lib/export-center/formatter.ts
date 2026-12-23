import { formatDate, formatDateTime } from '../datetime';
import { applyMask, type MaskType } from '../masking';
import type { ExportColumn, ExportRuntimeContext } from './types';

export function formatExportValue<TRow extends Record<string, unknown>>(
  column: ExportColumn<TRow>,
  row: TRow,
): unknown {
  const raw = column.key ? row[column.key] : undefined;
  const value = column.transform ? column.transform(raw, row) : raw;
  if (value == null) return '';
  if (column.enumMap) return column.enumMap[String(value)] ?? value;
  if ((column.type === 'date' || column.type === 'datetime') && typeof value === 'string' && value.trim() === '')
    return '';
  if (column.type === 'datetime') return formatDateTime(value as Date | string | number);
  if (column.type === 'date') return formatDate(value as Date | string | number);
  if (column.type === 'boolean') return value ? '是' : '否';
  if (column.type === 'money') {
    const cents = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(cents) ? (cents / 100).toFixed(2) : '';
  }
  return value;
}

/** 敏感列未绑定策略也未声明类型时按字段名推断；无法判断则兜底保留前后各 1 位（不放行明文） */
function inferMaskType(fieldName: string): MaskType {
  if (/phone|mobile/i.test(fieldName)) return 'phone';
  if (/email/i.test(fieldName)) return 'email';
  if (/id_?card/i.test(fieldName)) return 'id_card';
  if (/bank/i.test(fieldName)) return 'bank_card';
  if (/address/i.test(fieldName)) return 'address';
  return 'custom';
}

/**
 * 格式化 + 脱敏一体的单元格取值。
 * 脱敏导出（masked）时敏感列统一打码：绑定 `maskKey` 的列按数据脱敏中心对该契约字段的生效策略打码
 * （策略停用即该列不再视为敏感，与页面口径一致）；未绑定的列按声明类型或字段名回退内置脱敏，
 * 确保 raw=false 时绝不输出明文敏感数据。
 */
export function formatExportCell<TRow extends Record<string, unknown>>(
  column: ExportColumn<TRow>,
  row: TRow,
  ctx: ExportRuntimeContext,
): unknown {
  const value = formatExportValue(column, row);
  if (ctx.raw || !column.sensitive) return value;
  if (value === '') return value;
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (column.maskKey && ctx.maskRules) {
    const rule = ctx.maskRules.get(column.maskKey);
    // 有策略映射但该字段不在其中 = 策略已停用，按页面口径放行
    return rule ? applyMask(text, rule.maskType, rule.customRule) : value;
  }
  const maskType = typeof column.sensitive === 'string' ? column.sensitive : inferMaskType(column.key ?? '');
  return applyMask(text, maskType, maskType === 'custom' ? { prefixKeep: 1, suffixKeep: 1 } : null);
}

export function excelExportCell<TRow extends Record<string, unknown>>(
  column: ExportColumn<TRow>,
  row: TRow,
  ctx: ExportRuntimeContext,
): unknown {
  const value = formatExportCell(column, row, ctx);
  // ExcelJS interprets object values as formulas or hyperlinks; source data stays literal.
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
  return column.type === 'money' && !column.sensitive && typeof value === 'string' && /^-?\d+\.\d{2}$/u.test(value)
    ? Number(value)
    : value;
}
