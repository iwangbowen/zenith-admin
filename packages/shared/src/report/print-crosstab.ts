import type {
  ReportPrintCell,
  ReportPrintCrosstabConfig,
  ReportPrintCrosstabValueField,
  ReportPrintGrid,
  ReportPrintMerge,
  ReportPrintSheet,
} from './contracts';
import type { ReportPrintRenderOptions } from './types';
import {
  ReportPrintValidationError,
  cloneCellStyle,
  getValue,
  normalizeDatasetKey,
  rowHeight,
  substituteCell,
} from './print-internal';
import type { DatasetContext, RenderedGridState, Row, TokenContext } from './print-internal';

export const DEFAULT_PRINT_CROSSTAB_BUDGET = {
  maxDynamicColumns: 256,
  maxCells: 100_000,
  maxBytes: 8 * 1024 * 1024,
} as const;

interface CrosstabAggState {
  count: number;
  numericCount: number;
  sum: number;
  min: number | null;
  max: number | null;
}

function createCrosstabAggState(): CrosstabAggState {
  return { count: 0, numericCount: 0, sum: 0, min: null, max: null };
}

function addCrosstabValue(state: CrosstabAggState, value: unknown): void {
  if (value === null || value === undefined || value === '') return;
  state.count++;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return;
  state.numericCount++;
  state.sum += numeric;
  state.min = state.min === null ? numeric : Math.min(state.min, numeric);
  state.max = state.max === null ? numeric : Math.max(state.max, numeric);
}

function crosstabValue(
  state: CrosstabAggState | undefined,
  aggregateName: ReportPrintCrosstabValueField['aggregate'],
  emptyValue: string | number | null | undefined,
): string | number | null {
  if (!state || state.count === 0) return emptyValue ?? null;
  switch (aggregateName) {
    case 'count':
      return state.count;
    case 'sum':
      return state.numericCount ? state.sum : (emptyValue ?? null);
    case 'avg':
      return state.numericCount ? state.sum / state.numericCount : (emptyValue ?? null);
    case 'max':
      return state.max ?? emptyValue ?? null;
    case 'min':
      return state.min ?? emptyValue ?? null;
  }
}

function dimensionPart(
  value: unknown,
  nullLabel: string,
): { key: string; label: string; rank: number; sortValue: string | number } {
  if (value === null || value === undefined) return { key: '0:null', label: nullLabel, rank: 0, sortValue: '' };
  if (typeof value === 'number')
    return { key: `1:number:${String(value)}`, label: String(value), rank: 1, sortValue: value };
  if (typeof value === 'boolean')
    return {
      key: `2:boolean:${value ? '1' : '0'}`,
      label: value ? 'true' : 'false',
      rank: 2,
      sortValue: value ? 1 : 0,
    };
  const label = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return { key: `3:string:${label}`, label, rank: 3, sortValue: label };
}

function dimensionTuple(row: Row, fields: string[], nullLabel: string) {
  const parts = fields.map((field) => dimensionPart(getValue(row, field), nullLabel));
  return {
    key: parts.map((part) => `${part.key.length}:${part.key}`).join('|'),
    labels: parts.map((part) => part.label),
    sortParts: parts.map((part) => ({ rank: part.rank, value: part.sortValue })),
  };
}

function compareDimensionKeys(
  left: { key: string; sortParts: Array<{ rank: number; value: string | number }> },
  right: { key: string; sortParts: Array<{ rank: number; value: string | number }> },
): number {
  for (let index = 0; index < Math.max(left.sortParts.length, right.sortParts.length); index += 1) {
    const leftPart = left.sortParts[index];
    const rightPart = right.sortParts[index];
    if (!leftPart) return -1;
    if (!rightPart) return 1;
    if (leftPart.rank !== rightPart.rank) return leftPart.rank - rightPart.rank;
    if (leftPart.value !== rightPart.value) return leftPart.value < rightPart.value ? -1 : 1;
  }
  return left.key === right.key ? 0 : left.key < right.key ? -1 : 1;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function crosstabValueFields(config: ReportPrintCrosstabConfig): ReportPrintCrosstabValueField[] {
  if (config.valueFields?.length) return config.valueFields;
  if (config.valueField && config.aggregate) {
    return [{ field: config.valueField, aggregate: config.aggregate, label: config.valueField }];
  }
  throw new ReportPrintValidationError('PRINT_CROSSTAB_VALUES_REQUIRED', '交叉表至少需要一个值字段');
}

function templateCellAt(grid: ReportPrintGrid, row: number, col: number): ReportPrintCell | undefined {
  return (
    grid.cells.find((cell) => cell.row === row && cell.col === col) ??
    grid.cells.filter((cell) => cell.row === row).sort((left, right) => right.col - left.col)[0]
  );
}

export function renderCrosstabSheet(
  sheet: ReportPrintSheet,
  rows: Row[],
  params: Record<string, unknown>,
  datasetContext: DatasetContext,
  budgetOverride?: ReportPrintRenderOptions['crosstabBudget'],
): RenderedGridState {
  const config = sheet.pageConfig?.crosstab;
  if (!config) {
    throw new ReportPrintValidationError('PRINT_CROSSTAB_CONFIG_REQUIRED', `Sheet「${sheet.name}」缺少交叉表配置`);
  }
  const valueFields = crosstabValueFields(config);
  const nullLabel = config.nullLabel ?? '(空)';
  const budget = { ...DEFAULT_PRINT_CROSSTAB_BUDGET, ...(budgetOverride ?? {}) };
  const rowDimensions = new Map<string, ReturnType<typeof dimensionTuple>>();
  const columnDimensions = new Map<string, ReturnType<typeof dimensionTuple>>();
  const matrix = new Map<string, Map<string, CrosstabAggState[]>>();
  const rowTotals = new Map<string, CrosstabAggState[]>();
  const columnTotals = new Map<string, CrosstabAggState[]>();
  const grandTotals = valueFields.map(() => createCrosstabAggState());
  let dimensionBytes = 0;

  for (const row of rows) {
    const rowDimension = dimensionTuple(row, config.rowFields, nullLabel);
    const columnDimension = dimensionTuple(row, config.columnFields, nullLabel);
    if (!rowDimensions.has(rowDimension.key)) {
      rowDimensions.set(rowDimension.key, rowDimension);
      dimensionBytes += utf8ByteLength(rowDimension.key) + utf8ByteLength(rowDimension.labels.join(''));
    }
    if (!columnDimensions.has(columnDimension.key)) {
      columnDimensions.set(columnDimension.key, columnDimension);
      dimensionBytes += utf8ByteLength(columnDimension.key) + utf8ByteLength(columnDimension.labels.join(''));
      const dynamicColumns =
        columnDimensions.size * valueFields.length + (config.showRowTotals ? valueFields.length : 0);
      if (dynamicColumns > budget.maxDynamicColumns) {
        throw new ReportPrintValidationError(
          'PRINT_CROSSTAB_COLUMNS_EXCEEDED',
          `交叉表动态列数 ${dynamicColumns} 超过上限 ${budget.maxDynamicColumns}`,
        );
      }
    }
    if (dimensionBytes > budget.maxBytes) {
      throw new ReportPrintValidationError(
        'PRINT_CROSSTAB_BYTES_EXCEEDED',
        `交叉表维度数据超过 ${budget.maxBytes} 字节上限`,
      );
    }
    const projectedColumns =
      config.rowFields.length +
      columnDimensions.size * valueFields.length +
      (config.showRowTotals ? valueFields.length : 0);
    const projectedRows = config.columnFields.length + 1 + rowDimensions.size + (config.showColumnTotals ? 1 : 0);
    const projectedCells = Math.max(projectedRows, 1) * Math.max(projectedColumns, 1);
    if (projectedCells > budget.maxCells) {
      throw new ReportPrintValidationError(
        'PRINT_CROSSTAB_CELLS_EXCEEDED',
        `交叉表单元格数 ${projectedCells} 超过上限 ${budget.maxCells}`,
      );
    }
    if (dimensionBytes + projectedCells * 96 > budget.maxBytes) {
      throw new ReportPrintValidationError(
        'PRINT_CROSSTAB_BYTES_EXCEEDED',
        `交叉表预计大小 ${dimensionBytes + projectedCells * 96} 字节超过上限 ${budget.maxBytes}`,
      );
    }
    let rowMap = matrix.get(rowDimension.key);
    if (!rowMap) {
      rowMap = new Map();
      matrix.set(rowDimension.key, rowMap);
    }
    let states = rowMap.get(columnDimension.key);
    if (!states) {
      states = valueFields.map(() => createCrosstabAggState());
      rowMap.set(columnDimension.key, states);
    }
    let rowTotalStates = rowTotals.get(rowDimension.key);
    if (!rowTotalStates) {
      rowTotalStates = valueFields.map(() => createCrosstabAggState());
      rowTotals.set(rowDimension.key, rowTotalStates);
    }
    let columnTotalStates = columnTotals.get(columnDimension.key);
    if (!columnTotalStates) {
      columnTotalStates = valueFields.map(() => createCrosstabAggState());
      columnTotals.set(columnDimension.key, columnTotalStates);
    }
    valueFields.forEach((valueField, index) => {
      const value = getValue(row, valueField.field);
      addCrosstabValue(states![index]!, value);
      addCrosstabValue(rowTotalStates![index]!, value);
      addCrosstabValue(columnTotalStates![index]!, value);
      addCrosstabValue(grandTotals[index]!, value);
    });
  }

  const sortedRows = [...rowDimensions.values()].sort(compareDimensionKeys);
  const sortedColumns = [...columnDimensions.values()].sort(compareDimensionKeys);
  const headerDepth = config.columnFields.length + 1;
  const totalColumnCount = config.showRowTotals ? valueFields.length : 0;
  const tableColumns = config.rowFields.length + sortedColumns.length * valueFields.length + totalColumnCount;
  const tableRows = headerDepth + sortedRows.length + (config.showColumnTotals ? 1 : 0);
  const estimatedCells = Math.max(tableRows, 1) * Math.max(tableColumns, 1);
  const estimatedBytes = dimensionBytes + estimatedCells * 96;
  if (estimatedCells > budget.maxCells) {
    throw new ReportPrintValidationError(
      'PRINT_CROSSTAB_CELLS_EXCEEDED',
      `交叉表单元格数 ${estimatedCells} 超过上限 ${budget.maxCells}`,
    );
  }
  if (estimatedBytes > budget.maxBytes) {
    throw new ReportPrintValidationError(
      'PRINT_CROSSTAB_BYTES_EXCEEDED',
      `交叉表预计大小 ${estimatedBytes} 字节超过上限 ${budget.maxBytes}`,
    );
  }

  const grid = sheet.grid;
  const headerRow = config.headerRow ?? 0;
  const dataRow = config.dataRow ?? Math.min(headerRow + 1, Math.max(grid.rows - 1, 0));
  const totalRow = config.totalRow ?? dataRow;
  const startColumn = config.startColumn ?? 0;
  for (const [label, row] of [
    ['表头', headerRow],
    ['数据', dataRow],
    ['总计', totalRow],
  ] as const) {
    if (row < 0 || row >= grid.rows) {
      throw new ReportPrintValidationError(
        'PRINT_CROSSTAB_TEMPLATE_ROW_INVALID',
        `交叉表${label}模板行 ${row} 超出网格`,
      );
    }
  }
  const templateRows = new Set([headerRow, dataRow, totalRow]);
  const prefixRows = Array.from({ length: headerRow }, (_value, index) => index).filter(
    (row) => !templateRows.has(row),
  );
  const lastTemplateRow = Math.max(headerRow, dataRow, totalRow);
  const suffixRows = Array.from(
    { length: Math.max(0, grid.rows - lastTemplateRow - 1) },
    (_value, index) => lastTemplateRow + index + 1,
  );
  const outputRows = prefixRows.length + tableRows + suffixRows.length;
  const outputColumns = Math.max(grid.cols, startColumn + tableColumns);
  const cells: ReportPrintCell[] = [];
  const merges: ReportPrintMerge[] = [];
  const rowHeights: number[] = [];
  const colWidths = [...(grid.colWidths ?? [])];
  const paramNames = new Set(Object.keys(params));
  const baseCtx: TokenContext = {
    datasetKey: normalizeDatasetKey(sheet.datasetKey),
    row: rows[0] ?? null,
    rows,
    groupRows: rows,
    pageRows: [],
    params,
    paramNames,
  };
  const copyStaticRow = (templateRow: number, outputRow: number) => {
    for (const cell of grid.cells.filter((item) => item.row === templateRow)) {
      cells.push({ ...substituteCell(cell, baseCtx, datasetContext), row: outputRow });
    }
    rowHeights[outputRow] = rowHeight(grid, templateRow);
    for (const merge of grid.merges ?? []) {
      if (merge.row === templateRow && merge.rowSpan === 1) merges.push({ ...merge, row: outputRow });
    }
  };
  prefixRows.forEach((templateRow, index) => copyStaticRow(templateRow, index));
  const tableStartRow = prefixRows.length;
  const headerStyle = (col: number) => cloneCellStyle(templateCellAt(grid, headerRow, col));
  const dataStyle = (col: number) => cloneCellStyle(templateCellAt(grid, dataRow, col));
  const totalStyle = (col: number) => cloneCellStyle(templateCellAt(grid, totalRow, col));
  const addCell = (row: number, col: number, value: ReportPrintCell['v'], style?: ReportPrintCell['s']) => {
    cells.push({ row, col, v: value, ...(style ? { s: style } : {}) });
  };

  config.rowFields.forEach((field, index) => {
    addCell(tableStartRow, startColumn + index, field, headerStyle(startColumn + index));
    if (headerDepth > 1)
      merges.push({ row: tableStartRow, col: startColumn + index, rowSpan: headerDepth, colSpan: 1 });
    colWidths[startColumn + index] = grid.colWidths?.[startColumn + index] ?? 120;
  });

  const dynamicStart = startColumn + config.rowFields.length;
  for (let level = 0; level < config.columnFields.length; level += 1) {
    let groupStart = 0;
    while (groupStart < sortedColumns.length) {
      const dimension = sortedColumns[groupStart]!;
      const prefix = dimension.sortParts.slice(0, level + 1);
      let groupEnd = groupStart + 1;
      while (
        groupEnd < sortedColumns.length &&
        sortedColumns[groupEnd]!.sortParts.slice(0, level + 1).every(
          (part, index) => part.rank === prefix[index]?.rank && part.value === prefix[index]?.value,
        )
      ) {
        groupEnd += 1;
      }
      const col = dynamicStart + groupStart * valueFields.length;
      const colSpan = (groupEnd - groupStart) * valueFields.length;
      addCell(tableStartRow + level, col, dimension.labels[level] ?? '', headerStyle(dynamicStart));
      if (colSpan > 1) merges.push({ row: tableStartRow + level, col, rowSpan: 1, colSpan });
      groupStart = groupEnd;
    }
  }
  sortedColumns.forEach((_column, columnIndex) => {
    const leafStart = dynamicStart + columnIndex * valueFields.length;
    valueFields.forEach((valueField, valueIndex) => {
      const col = leafStart + valueIndex;
      addCell(tableStartRow + headerDepth - 1, col, valueField.label ?? valueField.field, headerStyle(dynamicStart));
      colWidths[col] = grid.colWidths?.[dynamicStart] ?? 96;
    });
  });

  if (config.showRowTotals) {
    const totalStart = dynamicStart + sortedColumns.length * valueFields.length;
    valueFields.forEach((valueField, index) => {
      addCell(
        tableStartRow,
        totalStart + index,
        `${valueField.label ?? valueField.field} 合计`,
        headerStyle(dynamicStart),
      );
      if (headerDepth > 1)
        merges.push({ row: tableStartRow, col: totalStart + index, rowSpan: headerDepth, colSpan: 1 });
      colWidths[totalStart + index] = grid.colWidths?.[dynamicStart] ?? 96;
    });
  }

  sortedRows.forEach((rowDimension, rowIndex) => {
    const outputRow = tableStartRow + headerDepth + rowIndex;
    rowHeights[outputRow] = rowHeight(grid, dataRow);
    rowDimension.labels.forEach((label, index) =>
      addCell(outputRow, startColumn + index, label, dataStyle(startColumn + index)),
    );
    sortedColumns.forEach((columnDimension, columnIndex) => {
      const states = matrix.get(rowDimension.key)?.get(columnDimension.key);
      valueFields.forEach((valueField, valueIndex) => {
        const col = dynamicStart + columnIndex * valueFields.length + valueIndex;
        addCell(
          outputRow,
          col,
          crosstabValue(states?.[valueIndex], valueField.aggregate, config.emptyValue),
          dataStyle(dynamicStart),
        );
      });
    });
    if (config.showRowTotals) {
      const states = rowTotals.get(rowDimension.key);
      const totalStart = dynamicStart + sortedColumns.length * valueFields.length;
      valueFields.forEach((valueField, valueIndex) => {
        addCell(
          outputRow,
          totalStart + valueIndex,
          crosstabValue(states?.[valueIndex], valueField.aggregate, config.emptyValue),
          totalStyle(dynamicStart),
        );
      });
    }
  });

  if (config.showColumnTotals) {
    const outputRow = tableStartRow + headerDepth + sortedRows.length;
    rowHeights[outputRow] = rowHeight(grid, totalRow);
    addCell(outputRow, startColumn, '合计', totalStyle(startColumn));
    if (config.rowFields.length > 1)
      merges.push({ row: outputRow, col: startColumn, rowSpan: 1, colSpan: config.rowFields.length });
    sortedColumns.forEach((columnDimension, columnIndex) => {
      const states = columnTotals.get(columnDimension.key);
      valueFields.forEach((valueField, valueIndex) => {
        const col = dynamicStart + columnIndex * valueFields.length + valueIndex;
        addCell(
          outputRow,
          col,
          crosstabValue(states?.[valueIndex], valueField.aggregate, config.emptyValue),
          totalStyle(dynamicStart),
        );
      });
    });
    if (config.showRowTotals) {
      const totalStart = dynamicStart + sortedColumns.length * valueFields.length;
      valueFields.forEach((valueField, valueIndex) => {
        addCell(
          outputRow,
          totalStart + valueIndex,
          crosstabValue(grandTotals[valueIndex], valueField.aggregate, config.emptyValue),
          totalStyle(dynamicStart),
        );
      });
    }
  }

  for (let index = 0; index < headerDepth; index++) rowHeights[tableStartRow + index] = rowHeight(grid, headerRow);
  suffixRows.forEach((templateRow, index) => copyStaticRow(templateRow, tableStartRow + tableRows + index));
  const templateRowToOutputRows: number[][] = Array.from({ length: grid.rows }, () => []);
  templateRowToOutputRows[headerRow] = Array.from({ length: headerDepth }, (_value, index) => tableStartRow + index);
  templateRowToOutputRows[dataRow] = sortedRows.map((_value, index) => tableStartRow + headerDepth + index);
  if (config.showColumnTotals) templateRowToOutputRows[totalRow] = [tableStartRow + headerDepth + sortedRows.length];
  return {
    grid: {
      rows: outputRows,
      cols: outputColumns,
      colWidths,
      rowHeights,
      cells,
      ...(merges.length ? { merges } : {}),
    },
    rowDetails: Array.from({ length: outputRows }, () => []),
    templateRowToOutputRows,
  };
}
