import { useState } from 'react';
import { Button, Popover, Space, Typography } from '@douyinfe/semi-ui';
import { Filter } from 'lucide-react';
import { parseDbAdminColumnFilter } from '@zenith/shared/ops';
import type { DataGridColumn } from '@/components/data-grid';
import { ColumnFilterFields } from './ColumnFilterFields';
import { columnFilterError, defaultColumnFilter, encodeColumnFilter } from './column-filter';

interface ColumnFilterButtonProps {
  column: DataGridColumn;
  /** 当前筛选编码串（`op|value`），空串表示未筛选 */
  value: string;
  onChange: (encoded: string | null) => void;
}

/** 表头漏斗筛选按钮：Popover 内选择操作符 + 输入值，编码格式与后端 filters 协议一致 */
export function ColumnFilterButton({ column, value, onChange }: ColumnFilterButtonProps) {
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState(() => defaultColumnFilter(column));
  const active = value.length > 0;
  const error = columnFilterError(column, draft);

  const apply = () => {
    if (error) return;
    onChange(encodeColumnFilter(draft));
    setVisible(false);
  };

  const reset = () => {
    onChange(null);
    setVisible(false);
  };

  const content = (
    <div className="db-admin-column-filter">
      <Space vertical align="start" style={{ width: '100%' }}>
        <ColumnFilterFields column={column} filter={draft} onChange={setDraft} onEnter={apply} />
        {error && draft.value && (
          <Typography.Text type="danger" size="small">
            {error}
          </Typography.Text>
        )}
      </Space>
      <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between' }}>
        <Button size="small" theme="borderless" onClick={reset}>
          重置
        </Button>
        <Button size="small" theme="solid" type="primary" disabled={Boolean(error)} onClick={apply}>
          筛选
        </Button>
      </div>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="custom"
      visible={visible}
      onVisibleChange={setVisible}
      onClickOutSide={() => setVisible(false)}
      position="bottomRight"
      getPopupContainer={() => document.body}
    >
      <button
        type="button"
        className="dg-cell-action"
        aria-label={`筛选 ${column.name}`}
        style={
          active
            ? { color: 'var(--semi-color-primary)', background: 'var(--semi-color-primary-light-default)' }
            : undefined
        }
        onClick={(e) => {
          e.stopPropagation();
          if (!visible) setDraft(active ? parseDbAdminColumnFilter(value) : defaultColumnFilter(column));
          setVisible(!visible);
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Filter size={11} fill={active ? 'currentColor' : 'none'} />
      </button>
    </Popover>
  );
}
