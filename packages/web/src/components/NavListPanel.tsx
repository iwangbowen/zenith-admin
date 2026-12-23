import { Children, Fragment } from 'react';
import type { CSSProperties, ReactNode, Ref } from 'react';
import { Button, Checkbox, Dropdown, Input, List, Spin, Tooltip } from '@douyinfe/semi-ui';
import { MoreHorizontal, Search } from 'lucide-react';
import './NavListPanel.css';
import { MasterDetailLayout } from './MasterDetailLayout';

/* ─────────────────────────── NavListPanel ──────────────────────────────── */

export interface NavListPanelSearchProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onEnterPress?: () => void;
}

export interface NavListPanelProps<T = unknown> {
  title?: ReactNode;
  /** 标题栏右侧操作区（按钮/下拉菜单等） */
  headerExtra?: ReactNode;
  /** 如果提供，在标题栏下方渲染搜索输入框 */
  search?: NavListPanelSearchProps;
  loading?: boolean;
  emptyText?: string;
  /** 底部插槽（分页等） */
  footer?: ReactNode;
  /**
   * 数据源（Semi List 原生 `dataSource` + `renderItem` 模式，优先于 `children`）。
   * 配合 `renderItem` 使用，空数组时自动显示 `emptyText`。
   */
  dataSource?: T[];
  /** 渲染每个条目，配合 `dataSource` 使用 */
  renderItem?: (item: T, index: number) => ReactNode;
  /** 列表条目（与 `dataSource` 二选一） */
  children?: ReactNode;
  style?: CSSProperties;
  /** 是否去掉 body 的 padding（用于 Collapse 分组等场景） */
  bodyNoPadding?: boolean;
  /** rawBody 模式下的滚动容器，可接入虚拟列表。 */
  bodyRef?: Ref<HTMLDivElement>;
  /**
   * 原样渲染 children，不套内置的 Semi `<List>` 容器（用于分组 Collapse 等自定义布局，
   * 由调用方自行组合 `<List>` 与空状态）。默认 false：会把扁平 children 包进 `<List>`。
   */
  rawBody?: boolean;
}

export function NavListPanel<T = unknown>({
  title,
  headerExtra,
  search,
  loading,
  emptyText = '暂无数据',
  footer,
  dataSource,
  renderItem,
  children,
  style,
  bodyNoPadding,
  bodyRef,
  rawBody,
}: Readonly<NavListPanelProps<T>>) {
  const usingDataSource = dataSource !== undefined;
  const childCount = usingDataSource ? 0 : Children.count(children);
  const childrenContent = childCount > 0 ? children : null;

  /**
   * 搜索框节点，复用于 List header 槽（标准模式）或独立 div（rawBody 模式）。
   * 这里刻意不用 `KeywordInput`：那是搜索工具栏的筛选控件，带固定默认宽度；
   * 面板搜索框需要跟随容器自适应，不设 width。
   */
  const searchInput = search ? (
    <Input
      prefix={<Search size={14} />}
      placeholder={search.placeholder ?? '搜索'}
      value={search.value}
      onChange={search.onChange}
      onEnterPress={search.onEnterPress}
      showClear
      size="small"
    />
  ) : null;

  return (
    <div className="nav-list-panel" style={style}>
      {(title !== undefined || headerExtra !== undefined) && (
        <div className="nav-list-panel__header">
          {title !== undefined && <span className="nav-list-panel__title">{title}</span>}
          <div
            className={`nav-list-panel__header-extra${title === undefined ? ' nav-list-panel__header-extra--full' : ''}`}
          >
            {headerExtra}
            <span className="nav-list-panel__side-toggle">
              <MasterDetailLayout.SideToggle />
            </span>
          </div>
        </div>
      )}

      {rawBody ? (
        /* rawBody 模式（如 DbAdmin Collapse 分组）：保留 div 布局结构 */
        <>
          {searchInput !== null && <div className="nav-list-panel__search">{searchInput}</div>}
          <div
            ref={bodyRef}
            className={`nav-list-panel__body${bodyNoPadding ? ' nav-list-panel__body--no-padding' : ''}`}
          >
            {loading && (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                <Spin />
              </div>
            )}
            {!loading && children}
          </div>
          {footer != null && <div className="nav-list-panel__footer">{footer}</div>}
        </>
      ) : (
        /* 标准模式（Semi 带筛选器最佳实践）：
         *   - 搜索框 → List header 槽（固定不滚动）
         *   - 条目列表 → List 主体（Spin wrapper 承载滚动）
         *   - 分页 footer → List footer 槽（固定不滚动）
         *   - loading / 空状态 → List 原生 prop */
        <List
          split={false}
          loading={loading}
          emptyContent={<div className="nav-list-panel__empty">{emptyText}</div>}
          header={searchInput ?? undefined}
          footer={footer ?? undefined}
          dataSource={usingDataSource ? dataSource : undefined}
          renderItem={usingDataSource ? (renderItem as (item: unknown, index: number) => ReactNode) : undefined}
          className="nav-list-panel__list"
        >
          {usingDataSource ? null : childrenContent}
        </List>
      )}
    </div>
  );
}

/* ─────────────────────────── NavListItem ───────────────────────────────── */

export interface NavListItemProps {
  active?: boolean;
  onClick?: () => void;
  /** 主标题（加粗） */
  primary: ReactNode;
  /** 副标题（主标题后 · 分隔，省略样式） */
  secondary?: ReactNode;
  /** 悬浮提示内容（Semi Tooltip）；传入后悬浮条目主体时展示完整信息 */
  tooltip?: ReactNode;
  /** 底部元信息行（日期/大小/标签等，颜色更淡） */
  meta?: ReactNode;
  icon?: ReactNode;
  /**
   * 多选框（批量操作场景）。渲染在图标之前，点击不会顺带触发条目的 `onClick`
   * ——面板条目本身通常承担「选中查看」语义，勾选与选中必须彼此独立。
   */
  checkbox?: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    'aria-label'?: string;
  };
  /**
   * 右侧操作区，默认 hover/active 时才可见。
   * 如需始终显示，设置 `extraAlwaysVisible`。
   */
  extra?: ReactNode;
  /** 让 extra 区域始终可见（不随 hover 隐藏） */
  extraAlwaysVisible?: boolean;
  style?: CSSProperties;
  className?: string;
}

export function NavListItem({
  active,
  onClick,
  primary,
  secondary,
  tooltip,
  meta,
  icon,
  checkbox,
  extra,
  extraAlwaysVisible,
  style,
  className,
}: Readonly<NavListItemProps>) {
  const body = (
    <div className="nav-list-item__body" tabIndex={tooltip === undefined ? undefined : -1}>
      <div className="nav-list-item__row1">
        <span className="nav-list-item__primary">{primary}</span>
        {secondary !== undefined && (
          <>
            <span className="nav-list-item__sep">·</span>
            <span className="nav-list-item__secondary">{secondary}</span>
          </>
        )}
      </div>
      {meta !== undefined && <div className="nav-list-item__meta">{meta}</div>}
    </div>
  );

  return (
    <List.Item
      className={['nav-list-item', active ? 'nav-list-item--active' : '', className ?? ''].filter(Boolean).join(' ')}
      onClick={onClick}
      style={style}
    >
      {checkbox && (
        <span className="nav-list-item__check" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={checkbox.checked}
            onChange={(e) => checkbox.onChange(Boolean(e.target.checked))}
            aria-label={checkbox['aria-label']}
          />
        </span>
      )}
      {icon && <span className="nav-list-item__icon">{icon}</span>}

      {tooltip !== undefined ? (
        <Tooltip content={tooltip} position="right" showArrow className="nav-list-item__tooltip">
          {body}
        </Tooltip>
      ) : (
        body
      )}

      {extra !== undefined && (
        <div className={`nav-list-item__extra${extraAlwaysVisible ? ' nav-list-item__extra--visible' : ''}`}>
          {extra}
        </div>
      )}
    </List.Item>
  );
}

/* ─────────────────────────── NavListItemActions ────────────────────────── */

export interface NavListItemAction {
  key: string;
  label: ReactNode;
  /** 菜单项前的小图标，按 14px 传入（如 `<Pencil size={14} />`） */
  icon?: ReactNode;
  /** 危险动作（删除等）用红色文字 */
  danger?: boolean;
  /** 在该项前插入分隔线（通常用于把删除与其它动作分开） */
  dividerBefore?: boolean;
  /** 无权限时不渲染该项 */
  hidden?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * 列表条目右侧的「更多」菜单（`NavListItem` 的 `extra` 槽）：借用 `Dropdown` 承载编辑 / 删除等低频动作，
 * 触发按钮与菜单项都阻止冒泡（菜单经 portal 渲染，React 事件仍会冒泡到条目）以免顺带选中条目。全部动作都隐藏时不渲染。
 *
 * @example
 * extra={<NavListItemActions items={[
 *   { key: 'edit', label: '编辑', icon: <Pencil size={14} />, hidden: !canManage, onClick: () => openEdit(item) },
 *   { key: 'delete', label: '删除', icon: <Trash2 size={14} />, danger: true, dividerBefore: true, hidden: !canManage, onClick: () => remove(item) },
 * ]} />}
 */
export function NavListItemActions({ items }: Readonly<{ items: readonly NavListItemAction[] }>) {
  const visible = items.filter((item) => !item.hidden);
  if (visible.length === 0) return null;
  return (
    <Dropdown
      trigger="click"
      position="bottomRight"
      clickToHide
      render={
        <Dropdown.Menu>
          {visible.map((item, index) => (
            <Fragment key={item.key}>
              {item.dividerBefore && index > 0 ? <Dropdown.Divider /> : null}
              <Dropdown.Item
                type={item.danger ? 'danger' : undefined}
                disabled={item.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  item.onClick();
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {item.icon}
                  {item.label}
                </span>
              </Dropdown.Item>
            </Fragment>
          ))}
        </Dropdown.Menu>
      }
    >
      <Button
        theme="borderless"
        size="small"
        icon={<MoreHorizontal size={14} />}
        onClick={(e) => e.stopPropagation()}
      />
    </Dropdown>
  );
}
