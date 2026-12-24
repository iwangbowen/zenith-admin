import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHotkey } from '@tanstack/react-hotkeys';
import { usePreferences } from '@/hooks/usePreferences';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { COMPACT_PAGINATION_PROPS, DESKTOP_PAGINATION_PROPS, usePagination } from '@/hooks/usePagination';
import { Button, Checkbox, Dropdown, Radio, RadioGroup, Space, Switch, Table } from '@douyinfe/semi-ui';
import { RotateCcw, Rows3, Settings, Settings2, Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import type { ColumnProps, Data, TableProps } from '@douyinfe/semi-ui/lib/es/table';
import type { TableSizePreference } from '@/hooks/usePreferences';
import { ZENITH_OPERATION_COLUMN_SYMBOL, type ZenithOperationColumnMarker } from './table-column-meta';
import { resolveFlexColumns, stripFlexColumnProps, type FlexColumnProps } from './table-flex-columns';
import { withTableSortTips } from '@/utils/table-sorters';
import { useListUrl } from '@/hooks/useListUrl';
import { useVirtualizedTableLayout } from './useVirtualizedTableLayout';

type TableRecord = Data;
type ConfigurableColumn<RecordType extends TableRecord> = Omit<ColumnProps<RecordType>, 'children'> & {
  children?: ConfigurableColumn<RecordType>[];
  /** 弹性主列的最小宽度：不设 `width` 的列吸收剩余空间，容器过窄时保底该宽度（见 table-flex-columns.ts） */
  minWidth?: number;
} & ZenithOperationColumnMarker;

interface ColumnOption {
  key: string;
  title: string;
  alwaysVisible: boolean;
}

interface TableDisplaySettings {
  bordered?: boolean;
  striped?: boolean;
  headerBackground?: boolean;
  size?: TableSizePreference;
}

function readTableDisplaySettings(key: string): TableDisplaySettings {
  if (globalThis.window === undefined) return {};
  try {
    const raw = globalThis.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const settings = parsed as Record<string, unknown>;
    const result: TableDisplaySettings = {};
    if ('bordered' in settings && typeof settings.bordered === 'boolean') result.bordered = settings.bordered;
    if ('striped' in settings && typeof settings.striped === 'boolean') result.striped = settings.striped;
    if ('headerBackground' in settings && typeof settings.headerBackground === 'boolean') {
      result.headerBackground = settings.headerBackground;
    }
    if ('size' in settings && typeof settings.size === 'string') result.size = settings.size as TableSizePreference;
    return result;
  } catch {
    return {};
  }
}

function writeTableDisplaySettings(key: string, settings: TableDisplaySettings) {
  if (globalThis.window === undefined) return;
  try {
    if (Object.keys(settings).length === 0) {
      globalThis.localStorage.removeItem(key);
      return;
    }
    globalThis.localStorage.setItem(key, JSON.stringify(settings));
  } catch {
    // localStorage may be unavailable in private mode
  }
}

interface ConfigurableTableProps<RecordType extends TableRecord = TableRecord> extends TableProps<RecordType> {
  columnSettings?: boolean;
  columnSettingsKey?: string;
  columnSettingsLabel?: string;
  /** URL namespace for tables that sort data in the browser. */
  clientSortKey?: string;
  /** URL namespace for a full-data table with pagination and no clientSortKey. */
  clientPaginationKey?: string;
  onRefresh?: () => void;
  refreshLoading?: boolean;
  /** 虚拟列表填满有明确高度的父容器，滚动由表体处理。 */
  fitVirtualizedHeight?: boolean;
}

const MOBILE_ACTION_COLUMN_WIDTH = 64;
const STRIPED_ROW_CLASS_NAME = 'configurable-table-row--striped';
/** 开发期每类布局问题对每个表格只提示一次，避免每次渲染重复告警 */
const devWarned = new Set<string>();

function warnDevOnce(key: string, message: string) {
  if (!import.meta.env.DEV || devWarned.has(key)) return;
  devWarned.add(key);
  console.warn(`[ConfigurableTable] ${message}`);
}

function joinClassNames(...classNames: Array<string | false | null | undefined>): string | undefined {
  const next = classNames.filter(Boolean).join(' ');
  return next || undefined;
}

function getTitleText(title: ColumnProps<TableRecord>['title']): string | undefined {
  if (typeof title === 'string' || typeof title === 'number') return String(title);
  return undefined;
}

function getColumnKey<RecordType extends TableRecord>(
  column: ConfigurableColumn<RecordType>,
  index: number,
  path: number[],
): string {
  if (column.key !== undefined && column.key !== null) return String(column.key);

  const dataIndex = column.dataIndex as unknown;
  if (Array.isArray(dataIndex)) return dataIndex.map(String).join('.');
  if (typeof dataIndex === 'string' || typeof dataIndex === 'number') return String(dataIndex);

  const titleText = getTitleText(column.title);
  if (titleText) return `title:${titleText}`;

  return `column:${[...path, index].join('.')}`;
}

function isAlwaysVisibleColumn<RecordType extends TableRecord>(column: ConfigurableColumn<RecordType>): boolean {
  return isOperationColumn(column);
}

function isOperationColumn<RecordType extends TableRecord>(column: ConfigurableColumn<RecordType>): boolean {
  return column[ZENITH_OPERATION_COLUMN_SYMBOL] === true;
}

function getColumnLabel<RecordType extends TableRecord>(column: ConfigurableColumn<RecordType>, key: string): string {
  const titleText = getTitleText(column.title);
  if (titleText) return titleText;

  const dataIndex = column.dataIndex as unknown;
  if (Array.isArray(dataIndex)) return dataIndex.map(String).join('.');
  if (typeof dataIndex === 'string' || typeof dataIndex === 'number') return String(dataIndex);

  return key.replace(/^title:/, '').replace(/^column:/, '列 ');
}

function collectColumnOptions<RecordType extends TableRecord>(
  columns: ConfigurableColumn<RecordType>[],
  path: number[] = [],
): ColumnOption[] {
  return columns.flatMap((column, index) => {
    const key = getColumnKey(column, index, path);
    const children = column.children ?? [];
    if (children.length > 0) return collectColumnOptions(children, [...path, index]);

    return [
      {
        key,
        title: getColumnLabel(column, key),
        alwaysVisible: isAlwaysVisibleColumn(column),
      },
    ];
  });
}

function filterColumns<RecordType extends TableRecord>(
  columns: ConfigurableColumn<RecordType>[],
  hiddenKeys: Set<string>,
  compactActionColumn = false,
  path: number[] = [],
): ColumnProps<RecordType>[] {
  return columns.reduce<ColumnProps<RecordType>[]>((result, column, index) => {
    const key = getColumnKey(column, index, path);
    const children = column.children ?? [];

    if (children.length > 0) {
      const visibleChildren = filterColumns(children, hiddenKeys, compactActionColumn, [...path, index]);
      if (visibleChildren.length > 0) result.push({ ...column, children: visibleChildren });
      return result;
    }

    if (hiddenKeys.has(key) && !isAlwaysVisibleColumn(column)) return result;
    if (compactActionColumn && isOperationColumn(column)) {
      result.push({
        ...column,
        width: MOBILE_ACTION_COLUMN_WIDTH,
      });
      return result;
    }
    result.push(column);
    return result;
  }, []);
}

function getDefaultStorageKey(columnKeys: string[]): string {
  const pathname = globalThis.window === undefined ? 'ssr' : globalThis.window.location.pathname;
  return `zenith:table-columns:${pathname}:${columnKeys.join('|')}`;
}

function readHiddenKeys(storageKey: string): string[] {
  if (globalThis.window === undefined) return [];

  try {
    const raw = globalThis.localStorage.getItem(storageKey);
    if (!raw) return [];

    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function writeHiddenKeys(storageKey: string, hiddenKeys: string[]) {
  if (globalThis.window === undefined) return;

  try {
    if (hiddenKeys.length === 0) {
      globalThis.localStorage.removeItem(storageKey);
      return;
    }
    globalThis.localStorage.setItem(storageKey, JSON.stringify(hiddenKeys));
  } catch {
    // localStorage may be unavailable in private mode; table rendering should not fail.
  }
}

function removeHiddenKey(prev: string[], key: string): string[] {
  return prev.filter((k) => k !== key);
}

function addHiddenKey(prev: string[], key: string): string[] {
  return Array.from(new Set([...prev, key]));
}

export function ConfigurableTable<RecordType extends TableRecord = TableRecord>({
  columns,
  columnSettings = true,
  columnSettingsKey,
  columnSettingsLabel = '列设置',
  clientSortKey,
  clientPaginationKey,
  onRefresh,
  refreshLoading = false,
  fitVirtualizedHeight = false,
  ...tableProps
}: Readonly<ConfigurableTableProps<RecordType>>) {
  const { preferences, canOverridePreference, canEditPreference } = usePreferences();
  const isMobile = useIsMobile();
  const {
    bordered,
    className,
    onRow,
    onChange,
    size,
    pagination,
    scroll: _scroll,
    rowSelection,
    expandedRowRender,
    hideExpandedColumn,
    sticky,
    resizable,
    virtualized,
    components,
    loading,
    ...restTableProps
  } = tableProps;
  const { rootRef, fitted, scroll, virtualizedWrapperWidth, virtualizedChrome } = useVirtualizedTableLayout(
    tableProps,
    fitVirtualizedHeight,
  );
  // 手动刷新期间盖整表蒙层：轮询也会让 refreshLoading 变化，但只有点击刷新按钮才置位，
  // 避免轮询列表每隔几秒整表闪烁。请求结束后自动收起。
  const [manualRefreshing, setManualRefreshing] = useState(false);
  useEffect(() => {
    if (!manualRefreshing || refreshLoading) return;
    const timer = globalThis.setTimeout(() => setManualRefreshing(false), 150);
    return () => globalThis.clearTimeout(timer);
  }, [manualRefreshing, refreshLoading]);
  const handleRefresh = useCallback(() => {
    if (!onRefresh) return;
    setManualRefreshing(true);
    onRefresh();
  }, [onRefresh]);
  const effectiveLoading = loading || (manualRefreshing && refreshLoading);

  // 虚拟化表格的表头 table：Semi 写成 scroll.x（= wrapper）宽，而 body 行宽是各列之和，纵向滚动条占位使两者不等，
  // 表头列会被按比例拉伸而与行错位。经 components.header.outer 把表头 table 宽度改成各列之和即可对齐。
  const headerTableWidthRef = useRef(0);
  const VirtualizedHeaderTable = useMemo(() => {
    function HeaderTable({ style, ...rest }: React.TableHTMLAttributes<HTMLTableElement>) {
      const width = headerTableWidthRef.current;
      return <table {...rest} style={width > 0 ? { ...style, width } : style} />;
    }
    return HeaderTable;
  }, []);
  const effectiveComponents = useMemo<TableProps<RecordType>['components']>(() => {
    if (!virtualized) return components;
    return { ...components, header: { ...components?.header, outer: VirtualizedHeaderTable } };
  }, [components, virtualized, VirtualizedHeaderTable]);

  const clientPagingKey =
    pagination && typeof pagination === 'object' && pagination.currentPage == null
      ? (clientPaginationKey ?? clientSortKey)
      : undefined;
  const clientPaging = usePagination({
    urlKey: clientPagingKey,
    pageSize: typeof pagination === 'object' ? (pagination.pageSize ?? 10) : 10,
  });
  const clientPagination = clientPagingKey
    ? clientPaging.buildPagination(restTableProps.dataSource?.length ?? 0)
    : undefined;
  const effectivePagination = useMemo(() => {
    if (!pagination || typeof pagination === 'boolean') return pagination;
    // 移动端走紧凑分页预设（小尺寸 + hover 页码快速切换），桌面端展示总数与每页条数选择器；
    // 页面显式传入的分页配置仍可覆盖预设
    const defaults = isMobile ? COMPACT_PAGINATION_PROPS : DESKTOP_PAGINATION_PROPS;
    return { ...defaults, ...pagination, ...clientPagination };
  }, [pagination, isMobile, clientPagination]);
  const effectiveColumnSettings = (preferences.showTableColumnSettings ?? true) && columnSettings;
  const rawColumns = useMemo(() => (columns ?? []) as ConfigurableColumn<RecordType>[], [columns]);
  const columnOptions = useMemo(() => collectColumnOptions(rawColumns), [rawColumns]);
  const storageKey = useMemo(
    () => columnSettingsKey ?? getDefaultStorageKey(columnOptions.map((option) => option.key)),
    [columnOptions, columnSettingsKey],
  );
  const tableDisplayKey = useMemo(() => `${storageKey}:display`, [storageKey]);

  const [hiddenKeys, setHiddenKeys] = useState<string[]>(() => readHiddenKeys(storageKey));
  const [tableSettings, setTableSettings] = useState<TableDisplaySettings>(() =>
    readTableDisplaySettings(tableDisplayKey),
  );
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Esc 键退出全屏（仅全屏态生效；与其它按条件并存的 Esc 快捷键同时触发）
  useHotkey('Escape', () => setIsFullscreen(false), {
    enabled: isFullscreen,
    conflictBehavior: 'allow',
  });

  useEffect(() => {
    setHiddenKeys(readHiddenKeys(storageKey));
  }, [storageKey]);

  useEffect(() => {
    setTableSettings(readTableDisplaySettings(tableDisplayKey));
  }, [tableDisplayKey]);

  const effectiveBordered = canOverridePreference('tableBordered')
    ? (tableSettings.bordered ?? preferences.tableBordered ?? bordered)
    : preferences.tableBordered;
  const effectiveStriped = canOverridePreference('tableStriped')
    ? (tableSettings.striped ?? preferences.tableStriped ?? false)
    : preferences.tableStriped;
  const effectiveHeaderBackground = canOverridePreference('tableHeaderBackground')
    ? (tableSettings.headerBackground ?? preferences.tableHeaderBackground ?? false)
    : preferences.tableHeaderBackground;
  const effectiveSize = canOverridePreference('tableSize')
    ? (tableSettings.size ?? preferences.tableSize ?? size)
    : preferences.tableSize;

  const updateHiddenKeys = useCallback(
    (updater: (prev: string[]) => string[]) => {
      setHiddenKeys((prev) => {
        const next = updater(prev);
        writeHiddenKeys(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const updateTableSettings = useCallback(
    (partial: Partial<TableDisplaySettings>) => {
      setTableSettings((prev) => {
        const next = { ...prev, ...partial };
        writeTableDisplaySettings(tableDisplayKey, next);
        return next;
      });
    },
    [tableDisplayKey],
  );

  const configurableOptions = useMemo(() => columnOptions.filter((option) => !option.alwaysVisible), [columnOptions]);
  const hiddenKeySet = useMemo(() => new Set(hiddenKeys), [hiddenKeys]);
  const visibleColumns = useMemo(
    () => filterColumns(rawColumns, hiddenKeySet, isMobile),
    [rawColumns, hiddenKeySet, isMobile],
  );
  const responsiveColumns = useMemo(
    () => filterColumns(rawColumns, new Set<string>(), isMobile),
    [rawColumns, isMobile],
  );
  const effectiveOnRow = useMemo<TableProps<RecordType>['onRow']>(() => {
    if (!effectiveStriped) return onRow;

    return (record, index, rowStatus) => {
      const rowProps = onRow?.(record, index, rowStatus) ?? {};
      if (index === undefined || index % 2 !== 0) return rowProps;

      return {
        ...rowProps,
        className: joinClassNames(rowProps.className, STRIPED_ROW_CLASS_NAME),
      };
    };
  }, [effectiveStriped, onRow]);
  const tableClassName = joinClassNames(
    className,
    effectiveStriped && 'configurable-table__table--striped',
    effectiveHeaderBackground && 'configurable-table__table--header-background',
  );
  const effectiveColumns = effectiveColumnSettings ? visibleColumns : responsiveColumns;

  // 弹性主列：按当前可见列求和写入 scroll.x，防止 fixed 布局下操作列被按比例拉宽；
  // 列宽由用户拖拽（resizable）时 Semi 自行管理宽度，只剥离 minWidth 不介入
  const resolvedLayout = useMemo(() => {
    const flexColumns = effectiveColumns as FlexColumnProps<RecordType>[];
    if (resizable)
      return {
        columns: stripFlexColumnProps(flexColumns),
        scroll,
        fallbackColumnLabel: null,
        columnsTotalWidth: 0,
        ignoredScrollX: false,
      };
    // 首次渲染 chrome 尚未量到时先按整个 wrapper 宽度铺，body 观察器量到后再校正
    const fill =
      virtualized && virtualizedWrapperWidth > 0
        ? {
            wrapperWidth: virtualizedWrapperWidth,
            contentWidth: Math.max(0, virtualizedWrapperWidth - virtualizedChrome),
          }
        : undefined;
    return resolveFlexColumns(flexColumns, {
      scroll,
      rowSelection,
      expandedRowRender,
      hideExpandedColumn,
      sticky,
      fill,
    });
  }, [
    effectiveColumns,
    scroll,
    rowSelection,
    expandedRowRender,
    hideExpandedColumn,
    sticky,
    resizable,
    virtualized,
    virtualizedWrapperWidth,
    virtualizedChrome,
  ]);
  const clientSort = useListUrl(clientSortKey);
  const { active: clientSortActive, sortBy, sortOrder, update: updateClientSort } = clientSort;
  const clientPageRows = useMemo(() => {
    const rows = restTableProps.dataSource;
    if (!clientPagingKey || !rows) return rows;
    const sortColumn = resolvedLayout.columns.find(
      (column) =>
        typeof column.sorter === 'function' &&
        (sortBy === column.dataIndex || (sortBy === null && sortOrder === null && column.defaultSortOrder)),
    );
    const direction =
      sortBy === null && sortOrder === null
        ? sortColumn?.defaultSortOrder
        : sortOrder === 'asc'
          ? 'ascend'
          : sortOrder === 'desc'
            ? 'descend'
            : undefined;
    const compare = sortColumn?.sorter;
    const sorted =
      typeof compare === 'function' && (direction === 'ascend' || direction === 'descend')
        ? rows.toSorted((a, b) => (direction === 'ascend' ? 1 : -1) * compare(a, b, direction))
        : rows;
    const offset = (clientPaging.page - 1) * clientPaging.pageSize;
    return sorted.slice(offset, offset + clientPaging.pageSize);
  }, [
    restTableProps.dataSource,
    clientPagingKey,
    resolvedLayout.columns,
    sortBy,
    sortOrder,
    clientPaging.page,
    clientPaging.pageSize,
  ]);
  const columnsWithSortTips = useMemo(() => {
    const configured = clientSortActive
      ? resolvedLayout.columns.map((column) => {
          if (typeof column.sorter !== 'function' || typeof column.dataIndex !== 'string') return column;
          const current = sortBy === column.dataIndex && (sortOrder === 'asc' || sortOrder === 'desc');
          const defaultOrder = sortBy === null && sortOrder === null ? column.defaultSortOrder : undefined;
          return {
            ...column,
            sorter: clientPagingKey ? true : column.sorter,
            sortOrder: current ? (sortOrder === 'asc' ? 'ascend' : 'descend') : (defaultOrder ?? false),
          } as typeof column;
        })
      : resolvedLayout.columns;
    return withTableSortTips(configured);
  }, [clientSortActive, clientPagingKey, resolvedLayout.columns, sortBy, sortOrder]);
  const handleTableChange: TableProps<RecordType>['onChange'] = (change) => {
    const sorter = change.sorter;
    if (
      clientSortActive &&
      change.extra?.changeType === 'sorter' &&
      typeof sorter?.dataIndex === 'string' &&
      rawColumns.some((column) => column.dataIndex === sorter.dataIndex && typeof column.sorter === 'function')
    ) {
      const order = sorter.sortOrder === 'ascend' ? 'asc' : sorter.sortOrder === 'descend' ? 'desc' : '';
      updateClientSort({ sortBy: order ? sorter.dataIndex : null, sortOrder: order, page: null });
    }
    onChange?.(change);
  };
  // 表头 table 在同一次渲染里读取该值（Semi 会随 columns 变化重渲染表头）
  headerTableWidthRef.current = virtualized && !resizable ? resolvedLayout.columnsTotalWidth : 0;

  useEffect(() => {
    if (resolvedLayout.fallbackColumnLabel) {
      warnDevOnce(
        `${storageKey}:fallback`,
        `${storageKey}\n所有列都设置了固定宽度，已自动放开「${resolvedLayout.fallbackColumnLabel}」列吸收剩余空间。` +
          '请为主列去掉 width、改用 minWidth 显式声明弹性列（constraints-frontend.md → 搜索栏与表格）。',
      );
    }
    if (resolvedLayout.ignoredScrollX) {
      warnDevOnce(
        `${storageKey}:scroll-x`,
        `${storageKey}\nscroll.x 由各列宽度之和自动推导，页面传入的 scroll.x 已被忽略，请删除。`,
      );
    }
  }, [resolvedLayout.fallbackColumnLabel, resolvedLayout.ignoredScrollX, storageKey]);

  // 开发期校验操作列宽度：单元格无 overflow: hidden，内容超宽不会报错也不会截断，而是吃掉 padding 并挤压相邻固定列
  useEffect(() => {
    if (!import.meta.env.DEV || isMobile) return;
    const root = rootRef.current;
    if (!root) return;
    let widest = 0;
    let cellInner = 0;
    for (const actions of root.querySelectorAll<HTMLElement>('.semi-table-tbody .responsive-table-actions')) {
      // 按钮 loading 态会临时插入 spinner 加宽内容，不作为判定依据
      if (actions.querySelector('.semi-button-loading')) continue;
      const cell = actions.closest<HTMLElement>('.semi-table-row-cell');
      if (!cell) continue;
      const style = getComputedStyle(cell);
      cellInner = cell.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      widest = Math.max(widest, actions.getBoundingClientRect().width);
    }
    if (widest > cellInner && cellInner > 0) {
      warnDevOnce(
        `${storageKey}:operation-overflow:${Math.round(widest)}`,
        `${storageKey}\n操作列内容宽 ${Math.round(widest)}px 超过列内可用宽 ${Math.round(cellInner)}px，` +
          '请按 ui-patterns.md → 操作列 的公式复核 width，或用 desktopInlineKeys 收纳低频动作。',
      );
    }
  }, [restTableProps.dataSource, resolvedLayout.columns, storageKey, isMobile]);

  const handleResetColumns = useCallback(() => {
    updateHiddenKeys(() => []);
  }, [updateHiddenKeys]);

  const handleResetDisplaySettings = useCallback(() => {
    setTableSettings({});
    writeTableDisplaySettings(tableDisplayKey, {});
  }, [tableDisplayKey]);

  const settingsPanel = (
    <div className="column-settings-popover">
      <div className="column-settings-title">列表列配置</div>
      <Space vertical align="start" className="column-settings-list">
        {configurableOptions.map((option) => (
          <Checkbox
            key={option.key}
            checked={!hiddenKeySet.has(option.key)}
            onChange={(event) => {
              const checked = !!(event.target as EventTarget & { checked?: boolean }).checked;
              updateHiddenKeys((prev) =>
                checked ? removeHiddenKey(prev, option.key) : addHiddenKey(prev, option.key),
              );
            }}
          >
            {option.title}
          </Checkbox>
        ))}
      </Space>
      <div className="column-settings-footer">
        <Button theme="borderless" size="small" icon={<RotateCcw size={14} />} onClick={handleResetColumns}>
          恢复默认
        </Button>
      </div>
    </div>
  );

  const sizePanelContent = (
    <div className="table-size-panel">
      <div className="table-size-panel-title">表格尺寸</div>
      <RadioGroup
        direction="vertical"
        value={effectiveSize ?? 'small'}
        onChange={(e) => updateTableSettings({ size: e.target.value as TableSizePreference })}
      >
        <Radio value="small">紧凑</Radio>
        <Radio value="middle">适中</Radio>
        <Radio value="default">宽松</Radio>
      </RadioGroup>
    </div>
  );

  const displaySettingsPanelContent = (
    <div className="table-display-settings-panel">
      <div className="table-display-settings-title">表格显示</div>
      <div className="table-display-settings-list">
        {canEditPreference('tableBordered') && (
          <div className="table-display-settings-item">
            <span>显示表格边框</span>
            <Switch
              size="small"
              checked={!!effectiveBordered}
              onChange={(checked) => updateTableSettings({ bordered: checked })}
            />
          </div>
        )}
        {canEditPreference('tableStriped') && (
          <div className="table-display-settings-item">
            <span>启用斑马纹</span>
            <Switch
              size="small"
              checked={!!effectiveStriped}
              onChange={(checked) => updateTableSettings({ striped: checked })}
            />
          </div>
        )}
        {canEditPreference('tableHeaderBackground') && (
          <div className="table-display-settings-item">
            <span>启用表头背景</span>
            <Switch
              size="small"
              checked={!!effectiveHeaderBackground}
              onChange={(checked) => updateTableSettings({ headerBackground: checked })}
            />
          </div>
        )}
      </div>
      <div className="table-display-settings-footer">
        <Button theme="borderless" size="small" icon={<RotateCcw size={14} />} onClick={handleResetDisplaySettings}>
          恢复默认
        </Button>
      </div>
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={joinClassNames(
        'configurable-table',
        Boolean(virtualized) && 'configurable-table--virtualized',
        fitted && 'configurable-table--fit-height',
        isFullscreen && 'configurable-table--fullscreen',
      )}
    >
      <div className="configurable-table-actions">
        {onRefresh && (
          <Button
            type="tertiary"
            theme="borderless"
            icon={<RefreshCw size={14} />}
            loading={refreshLoading}
            aria-label="刷新"
            title="刷新"
            disabled={refreshLoading}
            onClick={handleRefresh}
          />
        )}
        {effectiveColumnSettings && configurableOptions.length > 0 && (
          <Dropdown trigger="click" render={settingsPanel}>
            <Button
              type="tertiary"
              theme="borderless"
              icon={<Settings2 size={14} />}
              aria-label={columnSettingsLabel}
              title={columnSettingsLabel}
            />
          </Dropdown>
        )}
        {canEditPreference('tableSize') && (
          <Dropdown trigger="click" render={sizePanelContent}>
            <Button
              type="tertiary"
              theme="borderless"
              icon={<Rows3 size={14} />}
              aria-label="表格尺寸"
              title="表格尺寸"
            />
          </Dropdown>
        )}
        {(canEditPreference('tableBordered') ||
          canEditPreference('tableStriped') ||
          canEditPreference('tableHeaderBackground')) && (
          <Dropdown trigger="click" render={displaySettingsPanelContent}>
            <Button
              type="tertiary"
              theme="borderless"
              icon={<Settings size={14} />}
              aria-label="表格显示设置"
              title="表格显示设置"
            />
          </Dropdown>
        )}
        <Button
          type="tertiary"
          theme="borderless"
          icon={isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          aria-label={isFullscreen ? '退出全屏' : '全屏展示'}
          title={isFullscreen ? '退出全屏（Esc）' : '全屏展示'}
          onClick={() => setIsFullscreen((v) => !v)}
        />
      </div>
      <Table<RecordType>
        {...restTableProps}
        dataSource={clientPageRows}
        loading={effectiveLoading}
        bordered={effectiveBordered}
        className={tableClassName}
        columns={columnsWithSortTips}
        scroll={resolvedLayout.scroll}
        rowSelection={rowSelection}
        expandedRowRender={expandedRowRender}
        hideExpandedColumn={hideExpandedColumn}
        sticky={sticky}
        resizable={resizable}
        virtualized={virtualized}
        components={effectiveComponents}
        onRow={effectiveOnRow}
        onChange={clientSortActive ? handleTableChange : onChange}
        pagination={effectivePagination}
        size={effectiveSize}
      />
    </div>
  );
}

export default ConfigurableTable;
