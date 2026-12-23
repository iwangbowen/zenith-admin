/**
 * 工作区 / 页面多标签共用的纯列表操作。
 *
 * 只负责「保留哪些、移除哪些、关闭后激活谁、如何重排」，
 * 持久化、关闭确认、会话销毁（PTY）、路由跳转等副作用全部留在调用方。
 */

export type TabKey = string | number;

export type TabCloseScope = 'one' | 'others' | 'left' | 'right' | 'all';

/** 页签右键菜单动作（语义化名称，映射到 closeTabs 的 scope） */
export type TabCloseAction = 'close' | 'closeOthers' | 'closeLeft' | 'closeRight' | 'closeAll';

export type TabCloseTarget<K extends TabKey = TabKey> =
  | { scope: Exclude<TabCloseScope, 'all'>; key: K }
  | { scope: 'all' };

/** 右键菜单动作 → closeTabs 关闭目标 */
export function tabCloseTarget<K extends TabKey>(action: TabCloseAction, key: K): TabCloseTarget<K> {
  switch (action) {
    case 'close':
      return { scope: 'one', key };
    case 'closeOthers':
      return { scope: 'others', key };
    case 'closeLeft':
      return { scope: 'left', key };
    case 'closeRight':
      return { scope: 'right', key };
    case 'closeAll':
      return { scope: 'all' };
  }
}

export interface CloseTabsOptions<T, K extends TabKey> {
  keyOf: (tab: T) => K;
  /** 不传表示所有标签均可关闭；固定页签 / 首页等不可关闭项由调用方声明 */
  isClosable?: (tab: T) => boolean;
  /** 关闭当前激活标签后优先激活哪一侧，默认 right（同位置右邻优先，无右邻回退左邻） */
  prefer?: 'left' | 'right';
}

export interface CloseTabsResult<T, K extends TabKey> {
  tabs: T[];
  activeKey: K | null;
  /** 被移除的标签（原始顺序），供调用方做业务清理（PTY 销毁、dirty 清理、最近关闭记录等） */
  removed: T[];
}

function pickNextActiveKey<T, K extends TabKey>(
  original: readonly T[],
  remaining: readonly T[],
  activeIndex: number,
  prefer: 'left' | 'right',
  keyOf: (tab: T) => K,
): K | null {
  if (remaining.length === 0) return null;
  if (activeIndex < 0) return keyOf(remaining[0]);
  const remainingKeys = new Set(remaining.map(keyOf));
  let right: K | null = null;
  for (let i = activeIndex + 1; i < original.length; i += 1) {
    const key = keyOf(original[i]);
    if (remainingKeys.has(key)) {
      right = key;
      break;
    }
  }
  let left: K | null = null;
  for (let i = activeIndex - 1; i >= 0; i -= 1) {
    const key = keyOf(original[i]);
    if (remainingKeys.has(key)) {
      left = key;
      break;
    }
  }
  if (prefer === 'right') return right ?? left ?? keyOf(remaining[0]);
  return left ?? right ?? keyOf(remaining[0]);
}

/**
 * 按关闭范围计算新的标签列表与激活项。
 *
 * - 关闭非激活标签时保持当前激活项不变；
 * - 关闭激活标签时按 prefer 选邻近的保留标签（默认右邻优先、末端回退左邻）；
 * - 不可关闭标签（首页 / 固定页签）在所有范围内都保留；
 * - 目标标签不存在时返回原列表副本（removed 为空），不产生副作用。
 */
export function closeTabs<T, K extends TabKey>(
  tabs: readonly T[],
  activeKey: K | null,
  target: TabCloseTarget<K>,
  options: CloseTabsOptions<T, K>,
): CloseTabsResult<T, K> {
  const { keyOf, isClosable = () => true, prefer = 'right' } = options;
  const anchorKey = target.scope === 'all' ? null : target.key;
  const anchorIndex = anchorKey === null ? -1 : tabs.findIndex((tab) => keyOf(tab) === anchorKey);
  if (anchorKey !== null && anchorIndex < 0) {
    return { tabs: [...tabs], activeKey, removed: [] };
  }
  const scope = target.scope;
  const removed: T[] = [];
  const nextTabs: T[] = [];
  tabs.forEach((tab, index) => {
    let shouldRemove = false;
    if (isClosable(tab)) {
      if (scope === 'all') shouldRemove = true;
      else if (scope === 'one') shouldRemove = index === anchorIndex;
      else if (scope === 'others') shouldRemove = index !== anchorIndex;
      else if (scope === 'left') shouldRemove = index < anchorIndex;
      else shouldRemove = index > anchorIndex;
    }
    if (shouldRemove) removed.push(tab);
    else nextTabs.push(tab);
  });
  if (removed.length === 0) {
    return { tabs: [...tabs], activeKey, removed };
  }
  const removedKeys = new Set(removed.map(keyOf));
  const nextKeys = new Set(nextTabs.map(keyOf));
  let nextActiveKey = activeKey;
  if (activeKey !== null && (removedKeys.has(activeKey) || !nextKeys.has(activeKey))) {
    const activeIndex = tabs.findIndex((tab) => keyOf(tab) === activeKey);
    nextActiveKey = pickNextActiveKey(tabs, nextTabs, activeIndex, prefer, keyOf);
  }
  return { tabs: nextTabs, activeKey: nextActiveKey, removed };
}

export interface TabClosableFlags {
  hasClosableLeft: boolean;
  hasClosableRight: boolean;
  hasClosableOthers: boolean;
  hasAnyClosable: boolean;
}

/**
 * 一次 O(n) 前缀扫描计算每个标签的关闭左侧 / 右侧 / 其他 / 全部可用性。
 */
export function computeClosableFlags<T>(
  tabs: readonly T[],
  isClosable: (tab: T) => boolean = () => true,
): TabClosableFlags[] {
  const closableBefore: number[] = [];
  let seen = 0;
  for (const tab of tabs) {
    closableBefore.push(seen);
    if (isClosable(tab)) seen += 1;
  }
  const total = seen;
  return tabs.map((tab, index) => {
    const left = closableBefore[index];
    const self = isClosable(tab) ? 1 : 0;
    return {
      hasClosableLeft: left > 0,
      hasClosableRight: total - left - self > 0,
      hasClosableOthers: total - self > 0,
      hasAnyClosable: total > 0,
    };
  });
}

export interface ReorderTabsOptions<T, K extends TabKey> {
  keyOf: (tab: T) => K;
  /** 额外的排序约束（如首页 / 固定分区不可跨区拖拽）；不满足时返回原数组引用 */
  canMove?: (from: T, to: T, tabs: readonly T[]) => boolean;
}

/**
 * 把 fromKey 移动到 toKey 所在位置（落点目标之后）。
 * 无变化或 constraints 拒绝时返回原数组引用，便于 setState bail out。
 */
export function reorderTabList<T, K extends TabKey>(
  tabs: readonly T[],
  fromKey: K,
  toKey: K,
  options: ReorderTabsOptions<T, K>,
): T[] {
  if (fromKey === toKey) return tabs as T[];
  const { keyOf, canMove } = options;
  const from = tabs.findIndex((tab) => keyOf(tab) === fromKey);
  const to = tabs.findIndex((tab) => keyOf(tab) === toKey);
  if (from < 0 || to < 0) return tabs as T[];
  const fromTab = tabs[from];
  const toTab = tabs[to];
  if (canMove && !canMove(fromTab, toTab, tabs)) return tabs as T[];
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
