import { useId } from 'react';
import { DatePicker, Input, Select, Space, TagInput } from '@douyinfe/semi-ui';
import {
  DB_ADMIN_FILTER_OPERATOR_OPTIONS,
  dbAdminFilterNeedsValue,
  parseDbAdminFilterRange,
  type DbAdminBrowseRule,
} from '@zenith/shared/ops';
import { columnKind } from '@/components/data-grid/grid-format';
import { DateRangeFilter } from '@/components/search-filters';
import { formatDate, formatDateTimeForApi } from '@/utils/date';
import type { ColumnFilter, FilterColumn } from './column-filter';
import {
  BROWSE_OPERATOR_OPTIONS,
  browseOperatorsForColumn,
  changeBrowseOperator,
  operatorNeedsValues,
  type BrowseOperator,
} from './table-filter-draft';

export function ColumnFilterFields({
  column,
  filter,
  onChange,
  onEnter,
  disabled,
}: Readonly<{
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
    ? [
        new Date(`${range[0].replace(' ', 'T')}${kind === 'date' ? 'T00:00:00' : ''}`),
        new Date(`${range[1].replace(' ', 'T')}${kind === 'date' ? 'T00:00:00' : ''}`),
      ]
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
            <Select
              aria-labelledby={valueLabel}
              value={value || undefined}
              placeholder="选择值"
              disabled={disabled}
              onChange={(next) => updateValue(String(next))}
            >
              {choices.map((choice) => (
                <Select.Option key={choice} value={choice}>
                  {choice}
                </Select.Option>
              ))}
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

function parseDateValue(value: string, kind: 'date' | 'datetime'): Date | undefined {
  if (!value) return undefined;
  const normalized = value.replace(' ', 'T');
  const parsed = new Date(kind === 'date' ? `${normalized}T00:00:00` : normalized);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function parseRangeValue(values: readonly string[], kind: 'date' | 'datetime'): [Date, Date] | null {
  const start = parseDateValue(values[0] ?? '', kind);
  const end = parseDateValue(values[1] ?? '', kind);
  return start && end ? [start, end] : null;
}

/** 第二阶段筛选面板的结构化条件控件；保留旧 `ColumnFilterFields` 供快捷筛选继续使用。 */
export function BrowseRuleFields({
  column,
  rule,
  onChange,
  onEnter,
  disabled,
}: Readonly<{
  column: FilterColumn;
  rule: DbAdminBrowseRule;
  onChange: (rule: DbAdminBrowseRule) => void;
  onEnter?: () => void;
  disabled?: boolean;
}>) {
  const operatorLabel = useId();
  const valueLabel = useId();
  const { op, values } = rule;
  const kind = columnKind(column.dataType);
  const temporal = kind === 'date' || kind === 'datetime';
  const allowed = browseOperatorsForColumn(column);
  const operators = BROWSE_OPERATOR_OPTIONS.filter(({ value }) => allowed.includes(value));
  const choices = column.enumValues?.length ? column.enumValues : kind === 'bool' ? ['true', 'false'] : undefined;
  const useChoices = Boolean(choices) && (op === 'eq' || op === 'neq');
  const formatRangeDate = kind === 'date' ? formatDate : formatDateTimeForApi;
  const range = op === 'between' && temporal ? parseRangeValue(values, kind as 'date' | 'datetime') : null;
  const valueLabelText =
    op === 'in'
      ? '值列表'
      : op === 'between'
        ? kind === 'date'
          ? '日期范围'
          : kind === 'datetime'
            ? '时间范围'
            : '数值范围'
        : '值';

  const updateValues = (nextValues: string[]) => onChange({ ...rule, values: nextValues });
  const updateBetween = (index: 0 | 1, value: string) => {
    const nextValues = [values[0] ?? '', values[1] ?? ''];
    nextValues[index] = value;
    updateValues(nextValues);
  };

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
            const option = BROWSE_OPERATOR_OPTIONS.find((item) => item.value === next);
            if (option) onChange(changeBrowseOperator(rule, option.value as BrowseOperator));
          }}
        />
      </label>
      {operatorNeedsValues(op) && (
        <label className="db-admin-filter-field db-admin-filter-value">
          <span id={valueLabel}>{valueLabelText}</span>
          {op === 'between' ? (
            temporal ? (
              <DateRangeFilter
                type={kind === 'date' ? 'dateRange' : 'dateTimeRange'}
                width="100%"
                disabled={disabled}
                value={range}
                onChange={(dates) => updateValues(dates ? dates.map(formatRangeDate) : ['', ''])}
              />
            ) : (
              <Space spacing={8} style={{ display: 'flex', width: '100%' }}>
                <Input
                  aria-label={`${column.name} 起始值`}
                  value={values[0] ?? ''}
                  placeholder="最小值"
                  inputMode="decimal"
                  disabled={disabled}
                  onChange={(next) => updateBetween(0, next)}
                  onEnterPress={onEnter}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <Input
                  aria-label={`${column.name} 结束值`}
                  value={values[1] ?? ''}
                  placeholder="最大值"
                  inputMode="decimal"
                  disabled={disabled}
                  onChange={(next) => updateBetween(1, next)}
                  onEnterPress={onEnter}
                  style={{ flex: 1, minWidth: 0 }}
                />
              </Space>
            )
          ) : op === 'in' ? (
            choices ? (
              <Select
                aria-labelledby={valueLabel}
                multiple
                filter
                maxTagCount={3}
                showRestTagsPopover
                value={values}
                placeholder="选择多个值"
                disabled={disabled}
                onChange={(next) => {
                  const nextValues = Array.isArray(next) ? next.map(String) : next ? [String(next)] : [];
                  updateValues(nextValues);
                }}
              >
                {choices.map((choice) => (
                  <Select.Option key={choice} value={choice}>
                    {choice}
                  </Select.Option>
                ))}
              </Select>
            ) : (
              <TagInput
                aria-label={`${column.name} 值列表`}
                style={{ width: '100%' }}
                value={values}
                allowDuplicates={false}
                addOnBlur
                placeholder="输入值后回车，可添加多个"
                disabled={disabled}
                onChange={(next) => updateValues(Array.isArray(next) ? next : [])}
              />
            )
          ) : useChoices && choices ? (
            <Select
              aria-labelledby={valueLabel}
              value={values[0] || undefined}
              placeholder="选择值"
              disabled={disabled}
              onChange={(next) => updateValues([next == null ? '' : String(next)])}
            >
              {choices.map((choice) => (
                <Select.Option key={choice} value={choice}>
                  {choice}
                </Select.Option>
              ))}
            </Select>
          ) : temporal ? (
            <DatePicker
              aria-label={`${column.name} 值`}
              type={kind === 'date' ? 'date' : 'dateTime'}
              value={parseDateValue(values[0] ?? '', kind as 'date' | 'datetime')}
              placeholder={kind === 'date' ? '选择日期' : '选择日期时间'}
              style={{ width: '100%' }}
              disabled={disabled}
              onChange={(next) => updateValues([next ? formatRangeDate(next as Date) : ''])}
            />
          ) : (
            <Input
              aria-labelledby={valueLabel}
              value={values[0] ?? ''}
              placeholder={
                kind === 'int' || kind === 'number' ? '输入数值' : kind === 'uuid' ? '输入 UUID' : '输入筛选值'
              }
              inputMode={kind === 'int' || kind === 'number' ? 'decimal' : undefined}
              disabled={disabled}
              onChange={(next) => updateValues([next])}
              onEnterPress={onEnter}
            />
          )}
        </label>
      )}
    </>
  );
}
