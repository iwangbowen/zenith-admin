import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Banner, Button, Input, Space, Switch, Tag, TextArea, Tooltip, Typography } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import type { DbAdminColumn as ColumnInfo } from '@zenith/shared/ops';
import AppModal from '@/components/AppModal';
import { previewColumnsOf } from '@/components/data-grid';
import {
  buildInsertValues,
  buildUpdateChanges,
  columnHasDefault,
  columnValueKind,
  formatColumnText,
  initialFieldDraft,
  isColumnReadOnly,
  type FieldDraft,
} from './column-value';

const { Text } = Typography;

interface Props {
  open: boolean;
  mode: 'create' | 'edit';
  schema: string;
  table: string;
  columns: ColumnInfo[];
  primaryKey: string[];
  /** 编辑整行时的初始有效行（含已暂存值），只提交与其差异 */
  initial?: Record<string, unknown>;
  focusField?: string;
  /** 编辑的是网格新增草稿行（主键仍可填写） */
  isDraftRow?: boolean;
  /** 异步保存期间冻结编辑 / 关闭 */
  disabled?: boolean;
  onClose: () => void;
  /** 暂存结果：新增为完整插入值；编辑为与 initial 的差异字段 */
  onStage: (values: Record<string, unknown>) => void;
}

function isLongField(column: ColumnInfo): boolean {
  const kind = columnValueKind(column.dataType);
  if (kind === 'json' || kind === 'array') return true;
  const t = column.dataType.trim().toLowerCase();
  return /^(text|jsonb?|array)/.test(t) || t.endsWith('[]');
}

function buildInitialDrafts(
  columns: ColumnInfo[],
  initial: Record<string, unknown> | undefined,
  mode: 'create' | 'edit',
): Record<string, FieldDraft> {
  const drafts: Record<string, FieldDraft> = {};
  for (const column of columns) {
    if (isColumnReadOnly(column) || previewColumnsOf(initial).includes(column.name)) continue;
    drafts[column.name] = initialFieldDraft(initial?.[column.name], column, { create: mode === 'create' });
  }
  return drafts;
}

export function RowEditModal(props: Readonly<Props>): JSX.Element {
  const {
    open,
    mode,
    schema,
    table,
    columns,
    primaryKey,
    initial,
    focusField,
    isDraftRow,
    disabled,
    onClose,
    onStage,
  } = props;
  // useEditModal 例外：db-admin 行编辑器由格子所选行 / 列结构动态驱动，只暂存不直接请求
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setDrafts(buildInitialDrafts(columns, initial, mode));
    setErrors({});
    setSubmitError(null);
    submitLockRef.current = false;
  }, [open, mode, columns, initial]);

  useEffect(() => {
    if (!open || !focusField) return;
    const timer = window.setTimeout(() => {
      const el = document.querySelector(
        `[data-row-field="${CSS.escape(focusField)}"] :is(input, textarea, [contenteditable="true"])`,
      );
      if (el instanceof HTMLElement) el.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open, focusField]);

  const kinds = useMemo(() => {
    const map = new Map<string, ReturnType<typeof columnValueKind>>();
    for (const column of columns) map.set(column.name, columnValueKind(column.dataType));
    return map;
  }, [columns]);

  const setDraft = (name: string, draft: FieldDraft) => {
    if (disabled) return;
    setDrafts((previous) => ({ ...previous, [name]: draft }));
    setErrors((previous) => {
      if (!previous[name]) return previous;
      const next = { ...previous };
      delete next[name];
      return next;
    });
    setSubmitError(null);
  };

  const failWithError = (message?: string) => {
    const text = message ?? '请检查输入';
    setSubmitError(text);
    const separator = text.indexOf('：');
    if (separator > 0 && separator < 80) {
      setErrors({ [text.slice(0, separator)]: text.slice(separator + 1) });
    }
  };

  const validateDrafts = (): { ok: true; values?: Record<string, unknown> } | { ok: false } => {
    if (mode === 'create') {
      const result = buildInsertValues(drafts, columns);
      if (!result.ok) {
        failWithError(result.error);
        return { ok: false };
      }
      return { ok: true, values: result.values };
    }
    if (primaryKey.length === 0 && !isDraftRow) {
      failWithError('该表无主键，无法保存对已有行的修改');
      return { ok: false };
    }
    const result = buildUpdateChanges(drafts, columns, initial ?? {});
    if (!result.ok) {
      failWithError(result.error);
      return { ok: false };
    }
    return { ok: true, values: result.values };
  };

  const handleSubmit = () => {
    if (disabled || submitLockRef.current) return;
    const result = validateDrafts();
    if (!result.ok) return;
    submitLockRef.current = true;
    const values = result.values ?? {};
    if (mode === 'edit' && Object.keys(values).length === 0) {
      onClose();
      return;
    }
    onStage(values);
    onClose();
  };

  const renderStateButtons = (column: ColumnInfo, draft: FieldDraft, allowDefault: boolean): JSX.Element | null => {
    const canNull = column.isNullable;
    if (!allowDefault && !canNull) return null;
    return (
      <Space spacing={2} className="db-row-field__states">
        {allowDefault && (
          <Button
            size="small"
            theme={draft.mode === 'default' ? 'solid' : 'borderless'}
            type={draft.mode === 'default' ? 'primary' : 'tertiary'}
            disabled={disabled}
            onClick={() => setDraft(column.name, { mode: 'default' })}
            title="新增时省略该列，使用数据库默认值 / identity / 生成值"
          >
            默认
          </Button>
        )}
        {canNull && (
          <Button
            size="small"
            theme={draft.mode === 'null' ? 'solid' : 'borderless'}
            type={draft.mode === 'null' ? 'warning' : 'tertiary'}
            disabled={disabled}
            onClick={() => setDraft(column.name, { mode: 'null' })}
            title="写入 SQL NULL"
          >
            NULL
          </Button>
        )}
      </Space>
    );
  };

  const renderEditableField = (column: ColumnInfo): JSX.Element => {
    const kind = kinds.get(column.name) ?? 'text';
    const draft =
      drafts[column.name] ?? initialFieldDraft(initial?.[column.name], column, { create: mode === 'create' });
    const allowDefault = mode === 'create' && columnHasDefault(column);
    const isPrimaryKeyLocked = mode === 'edit' && primaryKey.includes(column.name) && !isDraftRow;
    const fieldDisabled = disabled || isPrimaryKeyLocked;
    const long = isLongField(column);
    const error = errors[column.name];
    const valueText = draft.mode === 'value' ? draft.text : '';
    const placeholder =
      draft.mode === 'null'
        ? 'NULL（输入内容即改为值）'
        : draft.mode === 'default'
          ? `使用默认值${column.defaultValue ? `（${column.defaultValue}）` : ''}，输入内容即改为值`
          : column.enumValues?.length
            ? `枚举：${column.enumValues.join(' / ')}`
            : column.dataType;
    const label = (
      <Space spacing={6} className="db-row-field__label-line">
        <Text strong>{column.name}</Text>
        {column.isPrimaryKey && (
          <Tag size="small" color="orange">
            PK
          </Tag>
        )}
        {isColumnReadOnly(column) && (
          <Tag size="small" color="grey">
            只读
          </Tag>
        )}
        {columnHasDefault(column) && mode === 'create' && (
          <Tag size="small" color="blue">
            有默认值
          </Tag>
        )}
        <span className="db-row-field__type">{column.dataType}</span>
        {column.comment && (
          <Tooltip content={column.comment}>
            <Info size={12} className="db-row-field__info" />
          </Tooltip>
        )}
      </Space>
    );
    const control = ((): JSX.Element => {
      if (kind === 'bool') {
        return (
          <Space spacing={8}>
            <Switch
              checked={draft.mode === 'value' && draft.text === 'true'}
              disabled={fieldDisabled}
              onChange={(checked) => setDraft(column.name, { mode: 'value', text: checked ? 'true' : 'false' })}
            />
            {draft.mode === 'null' && (
              <Text type="tertiary" size="small">
                SQL NULL
              </Text>
            )}
            {draft.mode === 'default' && (
              <Text type="tertiary" size="small">
                使用默认值
              </Text>
            )}
          </Space>
        );
      }
      if (long) {
        return (
          <TextArea
            value={valueText}
            disabled={fieldDisabled}
            placeholder={placeholder}
            autosize={{ minRows: kind === 'json' ? 3 : 2, maxRows: 8 }}
            onChange={(next) => setDraft(column.name, { mode: 'value', text: next })}
          />
        );
      }
      if (column.enumValues && column.enumValues.length > 0) {
        return (
          <select
            className="semi-input semi-input-default db-row-field__select"
            value={valueText}
            disabled={fieldDisabled}
            onChange={(event) => setDraft(column.name, { mode: 'value', text: event.target.value })}
          >
            <option value="">{draft.mode === 'null' ? 'NULL' : '请选择'}</option>
            {column.enumValues.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        );
      }
      return (
        <Input
          value={valueText}
          disabled={fieldDisabled}
          placeholder={placeholder}
          maxLength={column.maxLength ?? undefined}
          inputMode={kind === 'integer' ? 'numeric' : kind === 'numeric' ? 'decimal' : undefined}
          onChange={(next) => setDraft(column.name, { mode: 'value', text: next })}
        />
      );
    })();
    return (
      <div
        key={column.name}
        data-row-field={column.name}
        className={`db-row-field${long ? ' db-row-field--full' : ''}`}
      >
        <div className="db-row-field__head">
          {label}
          {!isPrimaryKeyLocked && renderStateButtons(column, draft, allowDefault)}
        </div>
        {control}
        {error && (
          <Text type="danger" size="small">
            {error}
          </Text>
        )}
      </div>
    );
  };

  const renderReadOnlyField = (column: ColumnInfo): JSX.Element => {
    const raw = initial?.[column.name];
    const text = raw === null || raw === undefined ? (column.isNullable ? 'NULL' : '') : formatColumnText(raw, column);
    const label = (
      <Space spacing={6} className="db-row-field__label-line">
        <Text strong>{column.name}</Text>
        {column.isPrimaryKey && (
          <Tag size="small" color="orange">
            PK
          </Tag>
        )}
        <Tag size="small" color="grey">
          {previewColumnsOf(initial).includes(column.name)
            ? '长字段预览'
            : column.generated
              ? 'GENERATED'
              : 'IDENTITY ALWAYS'}
        </Tag>
        <span className="db-row-field__type">{column.dataType}</span>
      </Space>
    );
    return (
      <div key={column.name} data-row-field={column.name} className="db-row-field">
        <div className="db-row-field__head">{label}</div>
        <Input value={mode === 'create' ? '数据库自动生成' : text} disabled />
      </div>
    );
  };

  const pkCols = columns.filter((column) => primaryKey.includes(column.name));
  const restCols = columns.filter((column) => !primaryKey.includes(column.name));
  const ordered = [...pkCols, ...restCols];

  return (
    <AppModal
      visible={open}
      title={`${mode === 'create' ? '新增行（暂存）' : '编辑行（暂存）'} · ${schema}.${table}`}
      onCancel={() => {
        if (!disabled) onClose();
      }}
      onOk={handleSubmit}
      okText={mode === 'create' ? '加入暂存' : '暂存修改'}
      cancelText="取消"
      width={920}
      okButtonProps={{ disabled: !!disabled }}
      cancelButtonProps={{ disabled: !!disabled }}
      bodyStyle={{ maxHeight: '72vh', overflowY: 'auto' }}
    >
      {mode === 'edit' && primaryKey.length === 0 && !isDraftRow && (
        <Banner
          type="warning"
          description="该表无主键，无法保存对已有行的修改"
          closeIcon={null}
          style={{ marginBottom: 12 }}
        />
      )}
      {mode === 'edit' && (
        <Text type="tertiary" size="small" className="db-row-form__hint">
          仅暂存与打开时有效行不同的字段；延迟到「审阅并保存」统一提交。
        </Text>
      )}
      {mode === 'create' && (
        <Text type="tertiary" size="small" className="db-row-form__hint">
          标有「有默认值」的列默认省略并使用数据库默认值；NULL 与空字符串分别提交。
        </Text>
      )}
      {submitError && <Banner type="danger" description={submitError} closeIcon={null} style={{ marginBottom: 12 }} />}
      <div className="auto-grid db-row-form-grid">
        {ordered.map((column) =>
          isColumnReadOnly(column) || previewColumnsOf(initial).includes(column.name)
            ? renderReadOnlyField(column)
            : renderEditableField(column),
        )}
      </div>
    </AppModal>
  );
}
