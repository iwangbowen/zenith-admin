import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Banner,
  Button,
  Divider,
  Radio,
  RadioGroup,
  Select,
  SideSheet,
  Space,
  TabPane,
  Tabs,
  Typography,
} from '@douyinfe/semi-ui';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import type { DbAdminBrowseRule, DbAdminBrowseSort, DbAdminColumn } from '@zenith/shared/ops';
import { ModalFooter } from '@/components/ModalFooter';
import { BrowseRuleFields } from './ColumnFilterFields';
import {
  BROWSE_SORT_DIRECTION_OPTIONS,
  defaultBrowseRule,
  isEmptyTableFilterDraft,
  validateTableFilterDraft,
  type TableFilterDraft,
  type TableFilterJoin,
  type TableFilterTab,
} from './table-filter-draft';
import { WhereFilterEditor } from './WhereFilterEditor';

export type { TableFilterDraft } from './table-filter-draft';

type RuleRow = { id: number; rule: DbAdminBrowseRule };
type SortRow = { id: number; sort: DbAdminBrowseSort };

export function TableFilterSheet({
  columns,
  rules,
  join,
  sort,
  where,
  canQuery,
  theme,
  onCheck,
  onApply,
  onClose,
}: Readonly<{
  columns: readonly DbAdminColumn[];
  rules: readonly DbAdminBrowseRule[];
  join: TableFilterJoin;
  sort: readonly DbAdminBrowseSort[];
  where: string;
  canQuery: boolean;
  theme: string;
  onCheck: (draft: TableFilterDraft, signal: AbortSignal) => Promise<void>;
  onApply: (draft: TableFilterDraft) => void;
  onClose: () => void;
}>) {
  const [ruleRows, setRuleRows] = useState<RuleRow[]>(() =>
    rules.map((rule, id) => ({
      id,
      rule: { ...rule, values: [...rule.values] },
    })),
  );
  const nextRuleId = useRef(rules.length);
  const [ruleJoin, setRuleJoin] = useState<TableFilterJoin>(join);
  const [sortRows, setSortRows] = useState<SortRow[]>(() =>
    sort.map((item, id) => ({
      id,
      sort: { ...item },
    })),
  );
  const nextSortId = useRef(sort.length);
  const [whereDraft, setWhereDraft] = useState(where);
  const [tab, setTab] = useState<TableFilterTab>('conditions');
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);
  const fieldLabelPrefix = useId();
  const sortLabelPrefix = useId();
  const columnMap = useMemo(() => new Map(columns.map((column) => [column.name, column])), [columns]);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
    },
    [],
  );

  const clearError = () => setError('');

  const updateRule = (id: number, rule: DbAdminBrowseRule) => {
    clearError();
    setRuleRows((current) => current.map((row) => (row.id === id ? { ...row, rule } : row)));
  };
  const removeRule = (id: number) => {
    clearError();
    setRuleRows((current) => current.filter((row) => row.id !== id));
  };
  const addRule = () => {
    const id = nextRuleId.current++;
    clearError();
    setRuleRows((current) => [...current, { id, rule: defaultBrowseRule(undefined) }]);
  };

  const updateSort = (id: number, patch: Partial<DbAdminBrowseSort>) => {
    clearError();
    setSortRows((current) => current.map((row) => (row.id === id ? { ...row, sort: { ...row.sort, ...patch } } : row)));
  };
  const removeSort = (id: number) => {
    clearError();
    setSortRows((current) => current.filter((row) => row.id !== id));
  };
  const addSort = () => {
    const used = new Set(sortRows.map((row) => row.sort.column));
    const candidate = columns.find((column) => !used.has(column.name));
    if (!candidate) return;
    const id = nextSortId.current++;
    clearError();
    setSortRows((current) => [...current, { id, sort: { column: candidate.name, dir: 'asc' } }]);
  };
  const moveSort = (id: number, offset: -1 | 1) => {
    clearError();
    setSortRows((current) => {
      const index = current.findIndex((row) => row.id === id);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      const moving = next[index];
      next[index] = next[target];
      next[target] = moving;
      return next;
    });
  };

  const handleClose = () => {
    requestSeq.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
    setApplying(false);
    onClose();
  };

  const apply = async () => {
    if (inFlight.current) return;
    const validation = validateTableFilterDraft({
      columns,
      rules: ruleRows.map(({ rule }) => rule),
      join: ruleJoin,
      sort: sortRows.map(({ sort: item }) => item),
      where: whereDraft,
      canQuery,
    });
    if (!validation.ok) {
      setTab(validation.issue.tab === 'sql' && !canQuery ? 'conditions' : validation.issue.tab);
      setError(validation.issue.message);
      return;
    }
    const { draft } = validation;
    setError('');
    if (isEmptyTableFilterDraft(draft)) {
      onApply(draft);
      return;
    }
    const controller = new AbortController();
    const sequence = requestSeq.current + 1;
    requestSeq.current = sequence;
    inFlight.current = controller;
    setApplying(true);
    try {
      await onCheck(draft, controller.signal);
      if (controller.signal.aborted || requestSeq.current !== sequence) return;
      onApply(draft);
    } catch (reason) {
      if (controller.signal.aborted || requestSeq.current !== sequence) return;
      setTab(canQuery && draft.where ? 'sql' : 'conditions');
      setError(reason instanceof Error && reason.message ? reason.message : '应用筛选失败');
    } finally {
      if (requestSeq.current === sequence) {
        if (inFlight.current === controller) inFlight.current = null;
        if (!controller.signal.aborted) setApplying(false);
      }
    }
  };

  const conditionEditor = (
    <div className="db-admin-filter-body">
      <Typography.Text type="secondary">同一字段可添加多条条件，按下方条件关系组合。</Typography.Text>
      <Space spacing={8}>
        <Typography.Text strong>条件关系</Typography.Text>
        <RadioGroup
          type="button"
          buttonSize="small"
          aria-label="条件组合关系"
          value={ruleJoin}
          disabled={applying}
          onChange={(event) => {
            clearError();
            setRuleJoin(event.target.value === 'or' ? 'or' : 'and');
          }}
        >
          <Radio value="and">全部满足（AND）</Radio>
          <Radio value="or">任一满足（OR）</Radio>
        </RadioGroup>
      </Space>
      {ruleRows.length === 0 && <Typography.Text type="tertiary">尚未添加条件，点击下方「添加条件」。</Typography.Text>}
      {ruleRows.map((row, index) => {
        const column = columnMap.get(row.rule.column);
        return (
          <Fragment key={row.id}>
            {index > 0 && <Divider margin={0} aria-hidden="true" />}
            <div className="db-admin-filter-condition">
              <label className="db-admin-filter-field">
                <span id={`${fieldLabelPrefix}-${row.id}`}>字段</span>
                <Select
                  aria-labelledby={`${fieldLabelPrefix}-${row.id}`}
                  placeholder="选择字段"
                  filter
                  value={row.rule.column || undefined}
                  disabled={applying}
                  onChange={(value) => {
                    const next = columns.find((item) => item.name === value);
                    if (next) updateRule(row.id, defaultBrowseRule(next));
                  }}
                >
                  {columns.map(({ name }) => (
                    <Select.Option key={name} value={name}>
                      {name}
                    </Select.Option>
                  ))}
                </Select>
              </label>
              {column && (
                <BrowseRuleFields
                  column={column}
                  rule={row.rule}
                  disabled={applying}
                  onChange={(rule) => updateRule(row.id, rule)}
                  onEnter={() => {
                    void apply();
                  }}
                />
              )}
              <Button
                className="db-admin-filter-remove"
                theme="borderless"
                icon={<X size={16} />}
                aria-label={
                  row.rule.column ? `移除 ${row.rule.column} 第 ${index + 1} 条条件` : `移除第 ${index + 1} 条空白条件`
                }
                disabled={applying}
                onClick={() => removeRule(row.id)}
              />
            </div>
          </Fragment>
        );
      })}
      <div>
        <Button icon={<Plus size={16} />} disabled={applying} onClick={addRule}>
          添加条件
        </Button>
      </div>
    </div>
  );

  const sortEditor = (
    <div className="db-admin-filter-body">
      <Typography.Text type="secondary">按优先级从上到下依次排序，可添加多列。</Typography.Text>
      {sortRows.length === 0 && <Typography.Text type="tertiary">尚未添加排序，点击下方「添加排序」。</Typography.Text>}
      {sortRows.map((row, index) => (
        <Fragment key={row.id}>
          {index > 0 && <Divider margin={0} aria-hidden="true" />}
          <div className="db-admin-filter-condition">
            <Typography.Text strong style={{ alignSelf: 'center', minWidth: 24 }}>
              #{index + 1}
            </Typography.Text>
            <label className="db-admin-filter-field">
              <span id={`${sortLabelPrefix}-${row.id}-column`}>排序字段</span>
              <Select
                aria-labelledby={`${sortLabelPrefix}-${row.id}-column`}
                placeholder="选择字段"
                filter
                value={row.sort.column || undefined}
                disabled={applying}
                onChange={(value) => {
                  if (typeof value === 'string') updateSort(row.id, { column: value });
                }}
              >
                {columns.map(({ name }) => (
                  <Select.Option
                    key={name}
                    value={name}
                    disabled={sortRows.some((item) => item.id !== row.id && item.sort.column === name)}
                  >
                    {name}
                  </Select.Option>
                ))}
              </Select>
            </label>
            <label className="db-admin-filter-field">
              <span id={`${sortLabelPrefix}-${row.id}-dir`}>方向</span>
              <Select
                aria-labelledby={`${sortLabelPrefix}-${row.id}-dir`}
                value={row.sort.dir}
                optionList={BROWSE_SORT_DIRECTION_OPTIONS}
                disabled={applying}
                onChange={(next) => {
                  if (next === 'asc' || next === 'desc') updateSort(row.id, { dir: next });
                }}
              />
            </label>
            <Space spacing={4} style={{ marginLeft: 'auto' }}>
              <Button
                theme="borderless"
                icon={<ArrowUp size={16} />}
                aria-label={`上移排序 ${row.sort.column || index + 1}`}
                disabled={applying || index === 0}
                onClick={() => moveSort(row.id, -1)}
              />
              <Button
                theme="borderless"
                icon={<ArrowDown size={16} />}
                aria-label={`下移排序 ${row.sort.column || index + 1}`}
                disabled={applying || index === sortRows.length - 1}
                onClick={() => moveSort(row.id, 1)}
              />
              <Button
                theme="borderless"
                icon={<X size={16} />}
                aria-label={`移除排序 ${row.sort.column || index + 1}`}
                disabled={applying}
                onClick={() => removeSort(row.id)}
              />
            </Space>
          </div>
        </Fragment>
      ))}
      <div>
        <Button icon={<Plus size={16} />} disabled={applying || sortRows.length >= columns.length} onClick={addSort}>
          添加排序
        </Button>
      </div>
    </div>
  );

  return (
    <SideSheet
      title="筛选与排序"
      visible
      width={640}
      closeOnEsc
      onCancel={handleClose}
      footer={<ModalFooter onCancel={handleClose} onOk={apply} loading={applying} okText="应用筛选" />}
    >
      <Tabs
        collapsible="auto"
        activeKey={tab}
        onChange={(key) => setTab(key === 'sort' ? 'sort' : key === 'sql' && canQuery ? 'sql' : 'conditions')}
      >
        <TabPane tab="条件筛选" itemKey="conditions">
          {conditionEditor}
        </TabPane>
        <TabPane tab="排序" itemKey="sort">
          {sortEditor}
        </TabPane>
        {canQuery && (
          <TabPane tab="高级 SQL" itemKey="sql">
            <div className="db-admin-filter-body">
              <Typography.Text type="secondary">输入 WHERE 后的表达式。它和条件筛选同时生效。</Typography.Text>
              {tab === 'sql' && (
                <WhereFilterEditor
                  columns={columns}
                  value={whereDraft}
                  theme={theme}
                  disabled={applying}
                  onChange={(value) => {
                    setError('');
                    setWhereDraft(value);
                  }}
                />
              )}
            </div>
          </TabPane>
        )}
      </Tabs>
      {error && <Banner type="danger" closeIcon={null} description={error} />}
    </SideSheet>
  );
}
