import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Checkbox, Dropdown, Empty, Select, Space, Tooltip } from '@douyinfe/semi-ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, History, MoreHorizontal, Pin, RefreshCw } from 'lucide-react';
import { NavListPanel } from '@/components/NavListPanel';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { tableSecondary, type TableItem } from './db-admin-helpers';
import { tableKey } from './table-workspace';

type KindFilter = 'all' | 'table' | 'view';
type DirectoryRow =
  | { type: 'pinned' | 'recent'; key: string }
  | { type: 'schema'; key: string; name: string; count: number; expanded: boolean }
  | { type: 'table'; key: string; item: TableItem };

const KIND_OPTIONS: { label: string; value: KindFilter }[] = [
  { label: '全部', value: 'all' },
  { label: '表', value: 'table' },
  { label: '视图', value: 'view' },
];
const getPopupContainer = () => document.body;

interface TableDirectoryProps {
  tables: TableItem[];
  loading: boolean;
  showInternalSchemas: boolean;
  onShowInternalSchemasChange: (show: boolean) => void;
  activeKey: string | null;
  pinnedKeys: readonly string[];
  recentKeys: readonly string[];
  onRefresh: () => void;
  onSelect: (item: TableItem) => void;
  renderMenu: (item: TableItem) => ReactNode;
}

interface DirectoryTableItemProps {
  item: TableItem;
  active: boolean;
  pinned: boolean;
  onSelect: TableDirectoryProps['onSelect'];
  renderMenu: TableDirectoryProps['renderMenu'];
}

const DirectoryTableItem = memo(function DirectoryTableItem({
  item,
  active,
  pinned,
  onSelect,
  renderMenu,
}: DirectoryTableItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const fullName = `${item.schema}.${item.name}`;
  const secondary = tableSecondary(item);

  return (
    <div className={`db-admin-directory__table${active ? ' db-admin-directory__table--active' : ''}`}>
      <Tooltip content={[fullName, secondary, pinned ? '已固定' : ''].filter(Boolean).join(' · ')}>
        <button
          type="button"
          className="db-admin-directory__table-button"
          data-table-key={tableKey(item.schema, item.name)}
          aria-current={active || undefined}
          onClick={() => onSelect(item)}
        >
          {pinned && <Pin size={12} className="db-admin-directory__pin" aria-hidden="true" />}
          <span className="db-admin-directory__table-label">
            <span className="db-admin-directory__table-name">{item.name}</span>
            {secondary && <span className="db-admin-directory__secondary">{secondary}</span>}
          </span>
        </button>
      </Tooltip>
      <Dropdown
        trigger="click"
        position="bottomLeft"
        render={menuOpen ? renderMenu(item) : null}
        onVisibleChange={setMenuOpen}
        getPopupContainer={getPopupContainer}
        clickToHide
        stopPropagation
      >
        <Button
          className="db-admin-directory__menu"
          size="small"
          theme="borderless"
          icon={<MoreHorizontal size={14} />}
          aria-label={`${fullName} 的操作`}
        />
      </Dropdown>
    </div>
  );
});

export const TableDirectory = memo(function TableDirectory({
  tables,
  loading,
  showInternalSchemas,
  onShowInternalSchemasChange,
  activeKey,
  pinnedKeys,
  recentKeys,
  onRefresh,
  onSelect,
  renderMenu,
}: TableDirectoryProps) {
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [collapsedSchemas, setCollapsedSchemas] = useState<ReadonlySet<string>>(() => new Set());
  const titleId = useId();
  const keyword = useDeferredValue(filter.trim());
  const pinyinReady = usePinyinReady();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedKeySet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);
  const tablesByKey = useMemo(() => new Map(tables.map((item) => [tableKey(item.schema, item.name), item])), [tables]);

  const grouped = useMemo(() => {
    const groups = new Map<string, TableItem[]>();
    for (const item of tables) {
      if (kind === 'table' && item.kind !== 'table') continue;
      if (kind === 'view' && item.kind === 'table') continue;
      if (keyword && !textMatches(`${item.schema}.${item.name}`, keyword) && !textMatches(item.comment ?? '', keyword))
        continue;
      const group = groups.get(item.schema);
      if (group) group.push(item);
      else groups.set(item.schema, [item]);
    }
    return Array.from(groups).sort(([a], [b]) => a.localeCompare(b));
    // 拼音词典加载后重新匹配当前搜索词。
    // oxlint-disable-next-line react/exhaustive-deps
  }, [tables, keyword, kind, pinyinReady]);

  const rows = useMemo(() => {
    const result: DirectoryRow[] = [];
    const appendShortcuts = (type: 'pinned' | 'recent', keys: readonly string[]) => {
      const start = result.length;
      for (const key of keys) {
        const item = tablesByKey.get(key);
        if (item && (type === 'pinned' || !pinnedKeySet.has(key))) {
          result.push({ type: 'table', key: `${type}:${key}`, item });
        }
      }
      if (result.length > start) result.splice(start, 0, { type, key: type });
    };
    if (!keyword) {
      appendShortcuts('pinned', pinnedKeys);
      appendShortcuts('recent', recentKeys);
    }
    for (const [name, items] of grouped) {
      const expanded = !collapsedSchemas.has(name);
      result.push({ type: 'schema', key: `schema:${name}`, name, count: items.length, expanded });
      if (!expanded) continue;
      for (const item of items) {
        result.push({ type: 'table', key: `table:${tableKey(item.schema, item.name)}`, item });
      }
    }
    return result;
  }, [collapsedSchemas, grouped, keyword, pinnedKeys, pinnedKeySet, recentKeys, tablesByKey]);

  const toggleSchema = (name: string) => {
    setCollapsedSchemas((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: useCallback((index: number) => rows[index].key, [rows]),
    estimateSize: useCallback((index: number) => (rows[index].type === 'table' ? 48 : 36), [rows]),
    overscan: 6,
  });

  useEffect(() => {
    virtualizer.scrollToOffset(0);
  }, [keyword, kind, showInternalSchemas, virtualizer]);

  return (
    <NavListPanel
      title={<span id={titleId}>数据库表</span>}
      headerExtra={
        <Space spacing={4}>
          <Select
            size="small"
            aria-labelledby={titleId}
            value={kind}
            onChange={(value) => setKind(value as KindFilter)}
            style={{ width: 96 }}
            optionList={KIND_OPTIONS}
          />
          <Tooltip content="刷新">
            <Button
              icon={<RefreshCw size={14} />}
              aria-label="刷新表目录"
              onClick={onRefresh}
              loading={loading}
              size="small"
              theme="borderless"
            />
          </Tooltip>
        </Space>
      }
      search={{
        value: filter,
        onChange: setFilter,
        placeholder: '搜索表名 / schema（Ctrl+P 快速打开）',
      }}
      loading={loading && tables.length === 0}
      footer={
        <Checkbox
          checked={showInternalSchemas}
          onChange={(event) => onShowInternalSchemasChange(Boolean(event.target.checked))}
        >
          显示内部 Schema
        </Checkbox>
      }
      bodyRef={scrollRef}
      bodyNoPadding
      rawBody
    >
      {rows.length > 0 && (
        <ul className="db-admin-directory" aria-label="数据库表目录" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((entry) => {
            const row = rows[entry.index];
            return (
              <li
                className="db-admin-directory__row"
                key={row.key}
                aria-posinset={entry.index + 1}
                aria-setsize={rows.length}
                style={{ top: entry.start, height: entry.size }}
              >
                {row.type === 'table' && (
                  <DirectoryTableItem
                    item={row.item}
                    active={tableKey(row.item.schema, row.item.name) === activeKey}
                    pinned={pinnedKeySet.has(tableKey(row.item.schema, row.item.name))}
                    onSelect={onSelect}
                    renderMenu={renderMenu}
                  />
                )}
                {row.type === 'schema' && (
                  <button
                    type="button"
                    className="db-admin-directory__schema"
                    aria-expanded={row.expanded}
                    onClick={() => toggleSchema(row.name)}
                  >
                    <ChevronRight size={14} className="db-admin-directory__schema-icon" aria-hidden="true" />
                    <span className="db-admin-directory__table-name">{row.name}</span>
                    <span className="db-admin-directory__secondary">{row.count} 张表</span>
                  </button>
                )}
                {row.type === 'pinned' && (
                  <span className="db-admin-directory__section">
                    <Pin size={13} aria-hidden="true" />
                    固定表
                  </span>
                )}
                {row.type === 'recent' && (
                  <span className="db-admin-directory__section">
                    <History size={13} aria-hidden="true" />
                    常用表
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!loading && grouped.length === 0 && <Empty title="无匹配的表" style={{ padding: 32 }} />}
    </NavListPanel>
  );
});
