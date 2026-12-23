import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Spin } from '@douyinfe/semi-ui';
import { X } from 'lucide-react';
import type { TabCloseAction, TabKey } from '@/utils/tab-list';
import { TabContextMenu, type TabContextMenuState } from './TabContextMenu';
import './TabBar.css';

export type TabBarVariant = 'line' | 'card' | 'outline';

export interface TabBarItem<K extends TabKey = string> {
  key: K;
  label: string;
  /** 悬浮提示，缺省为 label */
  title?: string;
  icon?: ReactNode;
  /** 未保存 / 暂存修改提示点 */
  dirty?: boolean;
  dirtyTitle?: string;
  /** 进行中（如保存中） */
  busy?: boolean;
  /** 固定标记 */
  pin?: ReactNode;
  /** 是否显示关闭按钮（仍需传 onClose） */
  closable?: boolean;
}

export interface TabBarProps<K extends TabKey> {
  items: readonly TabBarItem<K>[];
  activeKey: K | null;
  onActivate: (key: K) => void;
  /** 仅代表「请求关闭」：确认 / 业务清理由调用方完成 */
  onClose?: (key: K) => void;
  /** 传入后启用 HTML5 拖拽排序 */
  onReorder?: (fromKey: K, toKey: K) => void;
  onItemContextMenu?: (item: TabBarItem<K>, event: MouseEvent<HTMLDivElement>) => void;
  /** 内置页签右键菜单快捷关闭动作（关闭当前 / 其他 / 左侧 / 右侧 / 全部） */
  onContextMenuAction?: (action: TabCloseAction, key: K) => void;
  /** 标签栏左侧 / 右侧固定工具插槽 */
  leading?: ReactNode;
  trailing?: ReactNode;
  variant?: TabBarVariant;
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
  scrollRef?: Ref<HTMLDivElement>;
}

/**
 * 页面内工作区多标签栏（数据库表、Web 终端、SQL 控制台等）。
 *
 * 完全受控、无业务状态：不持久化、不挂载内容、不做关闭确认；
 * 视觉通过 variant 保留各场景原有样式，行为 / DOM 结构 / A11y 共用。
 */
export function TabBar<K extends TabKey>({
  items,
  activeKey,
  onActivate,
  onClose,
  onReorder,
  onItemContextMenu,
  onContextMenuAction,
  leading,
  trailing,
  variant = 'line',
  ariaLabel,
  className,
  style,
  scrollRef,
}: TabBarProps<K>) {
  const dragRef = useRef<K | null>(null);
  const [dragOverKey, setDragOverKey] = useState<K | null>(null);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState<K> | null>(null);
  const canReorder = !!onReorder;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>, key: K) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onActivate(key);
    }
  };

  const resetDrag = () => {
    dragRef.current = null;
    setDragOverKey(null);
  };

  return (
    <div className={`tab-bar tab-bar--${variant}${className ? ` ${className}` : ''}`} style={style}>
      {leading}
      <div ref={scrollRef} className="tab-bar__scroll" role="tablist" aria-label={ariaLabel}>
        {items.map((item) => {
          const isActive = item.key === activeKey;
          const isDragging = dragRef.current === item.key;
          const isDragOver = dragOverKey === item.key;
          const title = item.title ?? item.label;
          const itemClassName = [
            'tab-bar-item',
            isActive ? 'is-active' : '',
            isDragging ? 'is-dragging' : '',
            isDragOver ? 'is-drag-over' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div
              key={item.key}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              className={itemClassName}
              title={title}
              draggable={canReorder}
              onDragStart={
                canReorder
                  ? (event) => {
                      dragRef.current = item.key;
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', String(item.key));
                    }
                  : undefined
              }
              onDragOver={
                canReorder
                  ? (event) => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (dragRef.current !== item.key) setDragOverKey(item.key);
                    }
                  : undefined
              }
              onDrop={
                canReorder
                  ? (event) => {
                      event.preventDefault();
                      const fromKey = dragRef.current;
                      if (fromKey !== null && fromKey !== item.key) onReorder?.(fromKey, item.key);
                      resetDrag();
                    }
                  : undefined
              }
              onDragEnd={canReorder ? resetDrag : undefined}
              onDragLeave={
                canReorder
                  ? () => {
                      setDragOverKey((current) => (current === item.key ? null : current));
                    }
                  : undefined
              }
              onClick={() => onActivate(item.key)}
              onKeyDown={(event) => handleKeyDown(event, item.key)}
              onContextMenu={
                onItemContextMenu || onContextMenuAction
                  ? (event) => {
                      event.preventDefault();
                      onItemContextMenu?.(item, event);
                      if (onContextMenuAction) {
                        setContextMenu({ key: item.key, x: event.clientX, y: event.clientY });
                      }
                    }
                  : undefined
              }
            >
              {item.icon ? <span className="tab-bar-item__icon">{item.icon}</span> : null}
              {item.pin ? (
                <span className="tab-bar-item__pin" aria-hidden="true">
                  {item.pin}
                </span>
              ) : null}
              <span className="tab-bar-item__text">{item.label}</span>
              {item.dirty ? <span className="tab-bar-item__dirty" title={item.dirtyTitle} aria-hidden="true" /> : null}
              {item.busy ? <Spin size="small" className="tab-bar-item__busy" /> : null}
              {item.closable !== false && onClose ? (
                <button
                  type="button"
                  className="tab-bar-item__close"
                  aria-label={`关闭 ${item.label}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(item.key);
                  }}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      {trailing}
      {onContextMenuAction && (
        <TabContextMenu
          menu={contextMenu}
          tabs={items}
          keyOf={(item) => item.key}
          isClosable={(item) => item.closable !== false}
          onAction={onContextMenuAction}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
