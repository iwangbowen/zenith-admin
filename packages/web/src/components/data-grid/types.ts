import type * as React from 'react';

export interface DataGridColumn {
  /** 列名（唯一，同时作为取值 key） */
  name: string;
  /** 数据库类型串（如 integer / character varying / jsonb），驱动类型化渲染与对齐 */
  dataType?: string;
  /** 查询结果中保留数据库时间文本及其小数秒和时区。 */
  preserveDateTimeText?: boolean;
  /** 是否主键（表头钥匙标记 + 固定列） */
  isPrimaryKey?: boolean;
  nullable?: boolean;
  /** 外键信息（表头 FK 标记 + 单元格跳转） */
  fk?: { schema: string; table: string; columns: string[] } | null;
  /** 固定在左侧（在行号列之后按声明顺序排列） */
  pinned?: boolean;
  /** 列注释（表头 tooltip） */
  comment?: string | null;
  /** 枚举列取值（渲染下拉编辑器） */
  enumValues?: string[] | null;
  /** 只读列：已有行与新增行均不可编辑，粘贴 / 批量暂存同样跳过 */
  readOnly?: boolean;
  /** 列有数据库默认值（新增行未触碰该列时不发送该列，走 DB 默认值） */
  hasDefault?: boolean;
  /** 生成列（GENERATED ALWAYS）：禁止编辑与新增输入 */
  generated?: boolean;
  /** identity 列：always 禁止编辑与新增输入；by_default 允许显式输入 */
  identity?: 'always' | 'by_default' | null;
}

/** 单元格坐标（均为可见坐标系：row = 行下标，col = 可见列下标） */
export interface CellPos {
  row: number;
  col: number;
}

export type SortDir = 'asc' | 'desc';

export interface SortState {
  column: string;
  dir: SortDir;
}

/** 选区状态（reducer 管理） */
export interface SelectionState {
  /** 区域选择起点（也是 active cell） */
  anchor: CellPos | null;
  /** 区域选择终点 */
  focus: CellPos | null;
  /** Ctrl 离散选择，key = `${row}:${col}` */
  discrete: Set<string>;
  /** 行号列整行选择 */
  rows: Set<number>;
  /** 行选区间锚点（Shift 选行区间用） */
  rowAnchor: number | null;
}

export type SelectionAction =
  | { type: 'cellMouseDown'; pos: CellPos; shift: boolean; ctrl: boolean }
  | { type: 'cellDragOver'; pos: CellPos }
  | { type: 'rowClick'; row: number; shift: boolean; ctrl: boolean }
  | { type: 'move'; dRow: number; dCol: number; shift: boolean; rowCount: number; colCount: number }
  | { type: 'moveTo'; pos: CellPos; shift: boolean }
  | { type: 'selectAll'; rowCount: number }
  | { type: 'ensureCellSelected'; pos: CellPos }
  | { type: 'clear' };

/** 选区快照：右键菜单 / 复制时导出 */
export interface SelectionSnapshot {
  mode: 'rows' | 'cells' | 'none';
  /** 涉及的行下标（升序去重） */
  rowIndexes: number[];
  /** 逐行的单元格坐标（行内按列升序）；rows 模式下为整行所有可见列 */
  matrix: CellPos[][];
  cellCount: number;
}

export interface DataGridDeleteMutation {
  pk: Record<string, unknown>;
  /** 删除时从原始行 DATA_GRID_ROW_VERSION symbol 提取的版本号 */
  version?: string;
}

export interface DataGridUpdateMutation {
  pk: Record<string, unknown>;
  changes: Record<string, unknown>;
  originals: Record<string, unknown>;
}

export interface DataGridMutations {
  inserts: Array<Record<string, unknown>>;
  updates: DataGridUpdateMutation[];
  deletes: DataGridDeleteMutation[];
}

export type DataGridDiscardTarget =
  | { kind: 'insert'; index: number }
  | { kind: 'update' | 'delete'; pk: Record<string, unknown> };

export interface DataGridHandle {
  /** 导出当前选区快照 */
  getSelectionSnapshot: () => SelectionSnapshot;
  /** 当前可见列（pinned 优先排序，隐藏列已剔除；与快照 col 下标对齐） */
  getVisibleColumns: () => DataGridColumn[];
  /** 清空选区（含行选择） */
  clearSelection: () => void;
  scrollToTop: () => void;
  getScrollPosition: () => { top: number; left: number };
  scrollToPosition: (position: { top: number; left: number }) => void;
  focusCell: (position: CellPos) => void;
  /** 复制当前选区为 TSV（返回是否成功） */
  copySelection: () => Promise<boolean>;
  /** 导出内联编辑暂存变更集（batch-mutate / SQL 预览用） */
  getMutations: () => DataGridMutations;
  discardMutation: (target: DataGridDiscardTarget) => void;
  resolveDraftCell: (pk: Record<string, unknown>, column: string, current: unknown, keepDraft: boolean) => void;
  discardPending: () => void;
  /** 程序化暂存一个单元格值（右键「设为 NULL」等）；rowIndex 支持新增行区间 */
  stageCellValue: (rowIndex: number, columnName: string, value: unknown) => void;
  /**
   * 表单批量暂存一行值（单次 undo 快照）：逐列走现有 batch/undo 机制，
   * 支持已有行与新增行草稿；只写入传入的列，不覆盖未改字段，undefined 视为未提供。
   */
  stageRowValues: (rowIndex: number, values: Record<string, unknown>) => void;
  /** 应用暂存后的有效行数据（含新增行拼接在尾部） */
  getEffectiveRows: () => Array<Record<string, unknown>>;
  /** 按当前网格显示顺序返回已提交的行。 */
  getSourceRows: () => Array<Record<string, unknown>>;
  /** 追加一个新增行草稿并进入编辑（返回其行下标） */
  addNewRow: (initial?: Record<string, unknown>) => number;
  /** 标记删除（已有行）或移除（新增行草稿）指定行 */
  stageDeleteRows: (rowIndexes: number[]) => void;
  unstageDeleteRows: (rowIndexes: number[]) => void;
  /** 克隆行为新增草稿（自动清空主键列），返回克隆数量 */
  cloneRows: (rowIndexes: number[]) => number;
  /** 撤销 / 重做暂存变更 */
  undo: () => boolean;
  redo: () => boolean;
}

export interface DataGridProps {
  columns: DataGridColumn[];
  rows: Array<Record<string, unknown>>;
  /** 服务端总行数（状态条展示「已加载 x / 共 y」） */
  totalRows?: number;
  /** 是否还有更多数据可加载 */
  hasMore?: boolean;
  loadingMore?: boolean;
  /** 滚动接近底部时触发 */
  onLoadMore?: () => void;
  /** 受控排序状态（表头点击循环 asc → desc → none；服务端排序） */
  sortState?: SortState | null;
  onSortChange?: (s: SortState | null) => void;
  /** 显示表头和排序菜单的悬停提示，默认开启。 */
  showSortTip?: boolean;
  /** 数据刷新中（旧数据保持显示，状态条示忙）——配合 stale-while-revalidate 防闪烁 */
  refreshing?: boolean;
  /** 打开单元格详情（Enter / 角标 / 右键菜单由父层调用） */
  onOpenDetail?: (pos: CellPos) => void;
  /** 双击单元格（db-admin 用于打开行编辑） */
  onRowDoubleClick?: (rowIndex: number, columnName: string) => void;
  /** 单元格右键（组件已先保证该格进入选区，snapshot 为 ensure 后的最新选区） */
  onCellContextMenu?: (e: React.MouseEvent, pos: CellPos, snapshot: SelectionSnapshot) => void;
  /** 表头筛选渲染插槽（返回完整的漏斗按钮元素，如 Popover 包裹的 Button） */
  headerFilterRender?: (col: DataGridColumn) => React.ReactNode;
  onFkClick?: (columnName: string, value: unknown, rowIndex: number) => void;
  /** 行选择变化（供批量操作条） */
  onSelectedRowsChange?: (rows: Set<number>) => void;
  /** 启用内联编辑（需存在主键列；PK 列默认只读） */
  editable?: boolean;
  /** 覆盖默认的列可编辑判断（默认：非主键列可编辑；readOnly/generated/identity always 始终不可编辑） */
  isColumnEditable?: (col: DataGridColumn) => boolean;
  /**
   * 兼容开关：文本单元格输入 `NULL` 仍按 SQL NULL 处理（旧行为）。
   * 默认关闭：文本列输入 `NULL` 保存为字面字符串，SQL NULL 通过显式菜单暂存 JS null。
   */
  nullKeywordAsNull?: boolean;
  /** 暂存变更计数变化（供保存操作条）：modified=修改格数 added=新增行数 deleted=删除行数 */
  onPendingCountChange?: (counts: { modified: number; added: number; deleted: number; total: number }) => void;
  /** 行高，默认 32 */
  rowHeight?: number;
  /** 隐藏面板内暂停渲染行、监听滚动与加载更多，保留网格状态。 */
  suspendRows?: boolean;
  /** 列宽 / 列隐藏持久化 key（localStorage） */
  storageKey?: string;
  /** 状态条左侧插槽（M2 放变更提示） */
  statusExtra?: React.ReactNode;
  /** 追加在已加载行数后的提示 */
  statusHint?: React.ReactNode;
  /** 状态栏右侧的操作，显示在列设置图标旁 */
  statusActions?: React.ReactNode;
  /** 是否显示状态条，默认 true */
  showStatusBar?: boolean;
  className?: string;
  emptyText?: string;
}
