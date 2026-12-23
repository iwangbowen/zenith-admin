import { normalizeIdentifier } from './report-dataset-shared';
import type {
  ReportComputedField,
  ReportDataResult,
  ReportField,
  ReportFieldType,
  ReportResultField,
} from '@zenith/shared/report';

function inferFieldType(value: unknown): ReportFieldType {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(value)) return 'date';
  return 'string';
}

function buildResultFields(
  columns: string[],
  declaredFields: ReportField[] | undefined,
  computedFields: ReportComputedField[] | undefined,
  rows: Record<string, unknown>[],
): ReportResultField[] {
  const declared = new Map((declaredFields ?? []).map((field) => [normalizeIdentifier(field.name), field]));
  const computed = new Map((computedFields ?? []).map((field) => [normalizeIdentifier(field.name), field]));
  return columns.map((column) => {
    const declaredField = declared.get(normalizeIdentifier(column));
    if (declaredField) return { ...declaredField, source: 'declared' as const };
    const computedField = computed.get(normalizeIdentifier(column));
    if (computedField) {
      return {
        name: computedField.name,
        label: computedField.label,
        type: computedField.type ?? inferFieldType(rows[0]?.[column]),
        source: 'computed' as const,
      };
    }
    return {
      name: column,
      label: column,
      type: inferFieldType(rows[0]?.[column]),
      source: 'inferred' as const,
    };
  });
}

export function withFieldMetadata(
  result: Omit<ReportDataResult, 'fields'> | ReportDataResult,
  declaredFields: ReportField[] | undefined,
  computedFields: ReportComputedField[] | undefined,
): ReportDataResult {
  // 空结果时列名无从推断（静态/API/计算字段先追加可能只剩计算列），以数据集声明字段为主，再补齐结果元数据列；
  // 已有结果元数据（如 SQL 空集的列信息）且能对上声明字段时，以元数据为准，避免凭空多出未查询的列。
  const declaredColumns = [
    ...(declaredFields ?? []).map((field) => field.name),
    ...(computedFields ?? [])
      .map((field) => field.name)
      .filter((name) => !(declaredFields ?? []).some((field) => field.name === name)),
  ];
  const declaredNames = new Set((declaredFields ?? []).map((field) => field.name));
  const hasDeclaredColumn = result.columns.some((column) => declaredNames.has(column));
  const columns =
    result.columns.length === 0
      ? declaredColumns
      : result.rows.length === 0 && declaredNames.size > 0 && !hasDeclaredColumn
        ? [...declaredColumns, ...result.columns.filter((column) => !declaredColumns.includes(column))]
        : result.columns;
  return {
    ...result,
    columns,
    fields: buildResultFields(columns, declaredFields, computedFields, result.rows),
  };
}
