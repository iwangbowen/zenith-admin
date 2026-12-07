import { useId } from 'react';
import { Input, Select } from '@douyinfe/semi-ui';
import {
  DB_ADMIN_FILTER_OPERATOR_OPTIONS,
  dbAdminFilterNeedsValue,
  parseDbAdminFilterRange,
} from '@zenith/shared/ops';
import { columnKind } from '@/components/data-grid/grid-format';
import { DateRangeFilter } from '@/components/search-filters';
import { formatDate, formatDateTimeForApi } from '@/utils/date';
import type { ColumnFilter, FilterColumn } from './column-filter';

export function ColumnFilterFields({ column, filter, onChange, onEnter, disabled }: Readonly<{
  column: FilterColumn;
  filter: ColumnFilter;
  onChange: (filter: ColumnFilter) => void;
  onEnter?: () => void;
  disabled?: boolean;
}>) {
  const operatorLabel = useId();
  const valueLabel = useId();
  const { op, value } = filter;
  const kind = columnKind(column.dataType);
  const temporal = kind === 'date' || kind === 'datetime';
  const choices = column.enumValues?.length ? column.enumValues : kind === 'bool' ? ['true', 'false'] : undefined;
  const useChoices = choices && (op === 'eq' || op === 'neq');
  const operators = DB_ADMIN_FILTER_OPERATOR_OPTIONS.filter(({ value }) => temporal || value !== 'between');
  const range = op === 'between' ? parseDbAdminFilterRange(value) : null;
  const formatRangeDate = kind === 'date' ? formatDate : formatDateTimeForApi;
  const rangeValue: [Date, Date] | null = range
    ? [new Date(`${range[0].replace(' ', 'T')}${kind === 'date' ? 'T00:00:00' : ''}`),
      new Date(`${range[1].replace(' ', 'T')}${kind === 'date' ? 'T00:00:00' : ''}`)]
    : null;
  const updateValue = (value: string) => onChange({ op, value });

  return (
    <>
      <label className="db-admin-filter-field">
        <span id={operatorLabel}>运算符</span>
        <Select
          aria-labelledby={operatorLabel}
          value={op}
          optionList={operators}
          disabled={disabled}
          onChange={(next) => {
            const option = operators.find((item) => item.value === next);
            if (option) onChange({ op: option.value, value: '' });
          }}
        />
      </label>
      {dbAdminFilterNeedsValue(op) && (
        <label className="db-admin-filter-field db-admin-filter-value">
          <span id={valueLabel}>{op === 'between' ? '日期范围' : '值'}</span>
          {op === 'between' ? (
            <DateRangeFilter
              type={kind === 'date' ? 'dateRange' : 'dateTimeRange'}
              width="100%"
              disabled={disabled}
              value={rangeValue}
              onChange={(dates) => updateValue(dates ? JSON.stringify(dates.map(formatRangeDate)) : '')}
            />
          ) : useChoices ? (
            <Select aria-labelledby={valueLabel} value={value || undefined} placeholder="选择值" disabled={disabled}
              onChange={(next) => updateValue(String(next))}>
              {choices.map((choice) => <Select.Option key={choice} value={choice}>{choice}</Select.Option>)}
            </Select>
          ) : (
            <Input
              aria-labelledby={valueLabel}
              value={value}
              placeholder="输入筛选值"
              inputMode={kind === 'int' || kind === 'number' ? 'decimal' : undefined}
              disabled={disabled}
              onChange={updateValue}
              onEnterPress={onEnter}
            />
          )}
        </label>
      )}
    </>
  );
}
