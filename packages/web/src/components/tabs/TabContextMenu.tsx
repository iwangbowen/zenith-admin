import { Dropdown } from '@douyinfe/semi-ui';
import { ChevronLeft, ChevronRight, Trash2, X, XCircle } from 'lucide-react';
import { CursorContextDropdown } from '@/components/CursorContextDropdown';
import { computeClosableFlags, type TabCloseAction, type TabKey } from '@/utils/tab-list';

export interface TabContextMenuState<K extends TabKey = TabKey> {
  readonly key: K;
  readonly x: number;
  readonly y: number;
}

interface TabContextMenuProps<T, K extends TabKey> {
  readonly menu: TabContextMenuState<K> | null;
  readonly tabs: readonly T[];
  readonly keyOf: (tab: T) => K;
  readonly isClosable?: (tab: T) => boolean;
  readonly onAction: (action: TabCloseAction, key: K) => void;
  readonly onClose: () => void;
}

/**
 * 多页签统一右键菜单：关闭 / 关闭其他 / 关闭左侧 / 关闭右侧 / 全部关闭。
 * 可用状态基于 utils/tab-list 的 computeClosableFlags 一次前缀扫描计算；
 * 弹层定位复用 CursorContextDropdown，调用方只处理 onAction 业务语义。
 */
export function TabContextMenu<T, K extends TabKey>({
  menu,
  tabs,
  keyOf,
  isClosable = () => true,
  onAction,
  onClose,
}: TabContextMenuProps<T, K>) {
  if (!menu) return null;
  const flags = computeClosableFlags(tabs, isClosable);
  const targetIndex = tabs.findIndex((tab) => keyOf(tab) === menu.key);
  const targetFlags = targetIndex >= 0 ? flags[targetIndex] : null;
  const targetClosable = targetIndex >= 0 && isClosable(tabs[targetIndex]);

  const runAction = (action: TabCloseAction) => {
    onClose();
    onAction(action, menu.key);
  };

  return (
    <CursorContextDropdown
      point={menu}
      contextKey={String(menu.key)}
      onClose={onClose}
      render={
        <Dropdown.Menu>
          <Dropdown.Item icon={<X size={14} />} disabled={!targetClosable} onClick={() => runAction('close')}>
            关闭当前
          </Dropdown.Item>
          <Dropdown.Item
            icon={<XCircle size={14} />}
            disabled={!targetFlags?.hasClosableOthers}
            onClick={() => runAction('closeOthers')}
          >
            关闭其他
          </Dropdown.Item>
          <Dropdown.Item
            icon={<ChevronLeft size={14} />}
            disabled={!targetFlags?.hasClosableLeft}
            onClick={() => runAction('closeLeft')}
          >
            关闭左侧
          </Dropdown.Item>
          <Dropdown.Item
            icon={<ChevronRight size={14} />}
            disabled={!targetFlags?.hasClosableRight}
            onClick={() => runAction('closeRight')}
          >
            关闭右侧
          </Dropdown.Item>
          <Dropdown.Item
            icon={<Trash2 size={14} />}
            disabled={!targetFlags?.hasAnyClosable}
            onClick={() => runAction('closeAll')}
          >
            全部关闭
          </Dropdown.Item>
        </Dropdown.Menu>
      }
    />
  );
}
