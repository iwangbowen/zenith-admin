import { useEffect, useId, useRef, useState } from 'react';
import { Banner, Button, Select, SideSheet, TabPane, Tabs, Typography } from '@douyinfe/semi-ui';
import { Plus, X } from 'lucide-react';
import { parseDbAdminColumnFilter, type DbAdminColumn } from '@zenith/shared/ops';
import { ModalFooter } from '@/components/ModalFooter';
import { ColumnFilterFields } from './ColumnFilterFields';
import { columnFilterError, defaultColumnFilter, encodeColumnFilter, type ColumnFilter } from './column-filter';
import { WhereFilterEditor } from './WhereFilterEditor';

type DraftCondition = ColumnFilter & { id: number; column: string };

export function TableFilterSheet({ columns, filters, where, canQuery, theme, onCheck, onApply, onClose }: Readonly<{
  columns: readonly DbAdminColumn[];
  filters: Record<string, string>;
  where: string;
  canQuery: boolean;
  theme: string;
  onCheck: (filters: Record<string, string>, where: string, signal: AbortSignal) => Promise<void>;
  onApply: (filters: Record<string, string>, where: string) => void;
  onClose: () => void;
}>) {
  const [conditions, setConditions] = useState<DraftCondition[]>(() => Object.entries(filters).map(([column, encoded], id) => ({
    id, column, ...parseDbAdminColumnFilter(encoded),
  })));
  const nextId = useRef(conditions.length);
  const fieldLabelPrefix = useId();
  const [whereDraft, setWhereDraft] = useState(where);
  const [tab, setTab] = useState('conditions');
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const updateCondition = (id: number, patch: Partial<DraftCondition>) => {
    setError('');
    setConditions((current) => current.map((condition) => condition.id === id ? { ...condition, ...patch } : condition));
  };
  const apply = async () => {
    if (inFlight.current) return;
    const entries: [string, string][] = [];
    for (const condition of conditions) {
      const column = columns.find(({ name }) => name === condition.column);
      const message = column ? columnFilterError(column, condition) : '请选择字段';
      if (message) {
        setTab('conditions');
        setError(condition.column ? `${condition.column}：${message}` : message);
        return;
      }
      entries.push([condition.column, encodeColumnFilter(condition)]);
    }

    const nextFilters = Object.fromEntries(entries);
    const nextWhere = canQuery ? whereDraft.trim() : '';
    setError('');
    if (!entries.length && !nextWhere) {
      onApply(nextFilters, nextWhere);
      return;
    }
    const controller = new AbortController();
    inFlight.current = controller;
    setApplying(true);
    try {
      await onCheck(nextFilters, nextWhere, controller.signal);
      if (!controller.signal.aborted) onApply(nextFilters, nextWhere);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setTab(nextWhere ? 'sql' : 'conditions');
        setError(reason instanceof Error ? reason.message : '应用筛选失败');
      }
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setApplying(false);
    }
  };

  const conditionEditor = (
    <div className="db-admin-filter-body">
      <Typography.Text type="secondary">每个字段可添加一条条件，记录需满足全部条件。</Typography.Text>
      {conditions.map((condition) => {
        const column = columns.find(({ name }) => name === condition.column);
        return (
          <div className="db-admin-filter-condition" key={condition.id}>
            <label className="db-admin-filter-field">
              <span id={`${fieldLabelPrefix}-${condition.id}`}>字段</span>
              <Select
                aria-labelledby={`${fieldLabelPrefix}-${condition.id}`}
                placeholder="选择字段"
                filter
                value={condition.column || undefined}
                disabled={applying}
                onChange={(value) => {
                  const next = columns.find(({ name }) => name === value);
                  if (next) updateCondition(condition.id, { column: next.name, ...defaultColumnFilter(next) });
                }}
              >
                {columns.map(({ name }) => (
                  <Select.Option key={name} value={name} disabled={conditions.some((item) => item.id !== condition.id && item.column === name)}>
                    {name}
                  </Select.Option>
                ))}
              </Select>
            </label>
            {column && (
              <ColumnFilterFields column={column} filter={condition} disabled={applying}
                onChange={(filter) => updateCondition(condition.id, filter)} />
            )}
            <Button
              className="db-admin-filter-remove"
              theme="borderless"
              icon={<X size={16} />}
              aria-label={condition.column ? `移除 ${condition.column} 条件` : '移除空白条件'}
              disabled={applying}
              onClick={() => {
                setError('');
                setConditions((current) => current.filter(({ id }) => id !== condition.id));
              }}
            />
          </div>
        );
      })}
      <div>
        <Button
          icon={<Plus size={16} />}
          disabled={applying || conditions.length >= columns.length}
          onClick={() => {
            const id = nextId.current++;
            setConditions((current) => [...current, { id, column: '', ...defaultColumnFilter(undefined) }]);
          }}
        >添加条件</Button>
      </div>
    </div>
  );

  return (
    <SideSheet
      title="筛选表数据"
      visible
      width={640}
      closeOnEsc
      onCancel={onClose}
      footer={<ModalFooter onCancel={onClose} onOk={apply} loading={applying} okText="应用筛选" />}
    >
      {canQuery ? (
        <Tabs collapsible="auto" activeKey={tab} onChange={setTab}>
          <TabPane tab="条件筛选" itemKey="conditions">{conditionEditor}</TabPane>
          <TabPane tab="高级 SQL" itemKey="sql">
            <div className="db-admin-filter-body">
              <Typography.Text type="secondary">输入 WHERE 后的表达式。它和条件筛选同时生效。</Typography.Text>
              {tab === 'sql' && (
                <WhereFilterEditor columns={columns} value={whereDraft} theme={theme} disabled={applying}
                  onChange={(value) => { setError(''); setWhereDraft(value); }} />
              )}
            </div>
          </TabPane>
        </Tabs>
      ) : conditionEditor}
      {error && <Banner type="danger" closeIcon={null} description={error} />}
    </SideSheet>
  );
}
