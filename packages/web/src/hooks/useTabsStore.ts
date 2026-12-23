import { useState, useCallback, useRef, useEffect } from 'react';
import { TABS_STORAGE_KEY } from '@zenith/shared/core';
import { closeTabs, reorderTabList } from '@/utils/tab-list';

export interface TabItem {
  key: string;
  title: string;
  closable: boolean;
  pinned?: boolean;
  lastUsedAt?: number;
  /** 多页签图标（lucide 图标名）；非菜单路由（如工作流业务表单整页）由页面动态写入 */
  icon?: string;
}

const HOME_TAB: TabItem = { key: '/', title: '首页', closable: false };

/** 认证/公共路径不应作为标签页存在，清理历史持久化的脏标签 */
const NON_TAB_KEYS = new Set(['/login', '/reset-password']);

function readPersistedTabs(): { tabs: TabItem[]; activeKey: string } | null {
  try {
    const raw = localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tabs: TabItem[]; activeKey: string };
    if (!Array.isArray(parsed.tabs) || !parsed.tabs.length) return null;
    const cleaned = parsed.tabs.filter((t) => !NON_TAB_KEYS.has(t.key));
    const hasHome = cleaned.some((t) => t.key === '/');
    const tabs = hasHome ? cleaned : [HOME_TAB, ...cleaned];
    const persistedActive = typeof parsed.activeKey === 'string' ? parsed.activeKey : '/';
    const activeKey = tabs.some((t) => t.key === persistedActive) ? persistedActive : '/';
    return { tabs, activeKey };
  } catch {
    return null;
  }
}

/** 排序：home → pinned → regular */
function sortTabs(tabs: TabItem[]): TabItem[] {
  const home = tabs.filter((t) => t.key === '/');
  const pinned = tabs.filter((t) => t.pinned && t.key !== '/');
  const regular = tabs.filter((t) => !t.pinned && t.key !== '/');
  return [...home, ...pinned, ...regular];
}

const tabKeyOf = (tab: TabItem) => tab.key;
const tabIsClosable = (tab: TabItem) => tab.closable;

export function useTabsStore(
  maxCount: number = 20,
  onEvict?: (evicted: TabItem[], reason: 'overflow' | 'limit-reduced') => void,
  keepTabs: boolean = false,
  evictPolicy: 'fifo' | 'lru' = 'fifo',
  insertPolicy: 'append' | 'insert-next' = 'append',
) {
  const [tabs, setTabs] = useState<TabItem[]>(() => {
    if (!keepTabs) return [HOME_TAB];
    return readPersistedTabs()?.tabs ?? [HOME_TAB];
  });
  const [activeKey, setActiveKey] = useState<string>(() => {
    if (!keepTabs) return '/';
    return readPersistedTabs()?.activeKey ?? '/';
  });

  // 我们使用一个 ref 来在回调中获取最新的状态，以决定要返回的 nextActive
  const stateRef = useRef({ tabs, activeKey });
  useEffect(() => {
    stateRef.current = { tabs, activeKey };
  }, [tabs, activeKey]);

  // 待定的标签元信息：当页面 effect 早于布局 addTab effect 执行时（子 effect 先于父 effect），
  // setTabMeta 找不到标签，暂存于此，待 addTab 创建标签时应用
  const pendingMetaRef = useRef<Map<string, { title?: string; icon?: string }>>(new Map());

  // 用 ref 存 onEvict，避免将其加入 useCallback 依赖
  const onEvictRef = useRef(onEvict);
  useEffect(() => {
    onEvictRef.current = onEvict;
  }, [onEvict]);

  // 持久化标签页到 localStorage
  useEffect(() => {
    if (keepTabs) {
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify({ tabs, activeKey }));
    } else {
      localStorage.removeItem(TABS_STORAGE_KEY);
    }
  }, [tabs, activeKey, keepTabs]);

  // 用 ref 存 evictPolicy，避免加入 useCallback 依赖
  const evictPolicyRef = useRef(evictPolicy);
  useEffect(() => {
    evictPolicyRef.current = evictPolicy;
  }, [evictPolicy]); // 用 ref 存 insertPolicy
  const insertPolicyRef = useRef(insertPolicy);
  useEffect(() => {
    insertPolicyRef.current = insertPolicy;
  }, [insertPolicy]);
  // 选出要驱逐的标签页索引
  function pickEvictIdx(arr: TabItem[]): number {
    const closables = arr.map((t, i) => ({ i, t })).filter(({ t }) => t.closable);
    if (closables.length === 0) return -1;
    if (evictPolicyRef.current === 'lru') {
      // LRU：选 lastUsedAt 最小（最久未使用）
      closables.sort((a, b) => (a.t.lastUsedAt ?? 0) - (b.t.lastUsedAt ?? 0));
      return closables[0].i;
    }
    // FIFO：选数组中第一个可关闭的
    return closables[0].i;
  }

  const addTab = useCallback(
    (key: string, title?: string, icon?: string, fallbackTitle?: string) => {
      // 使用 stateRef 读取最新状态，以便在超限时调用 onEvict 回调
      const prev = stateRef.current.tabs;
      if (prev.some((t) => t.key === key)) {
        setActiveKey(key);
        return;
      }
      // 应用并清除该 key 的待定元信息；优先级：显式入参 > 待定 > 兜底标题 > key
      const pending = pendingMetaRef.current.get(key);
      if (pending) pendingMetaRef.current.delete(key);
      const finalTitle = title ?? pending?.title ?? fallbackTitle ?? key;
      const finalIcon = icon ?? pending?.icon;
      const newTab: TabItem = {
        key,
        title: finalTitle,
        closable: true,
        lastUsedAt: Date.now(),
        ...(finalIcon ? { icon: finalIcon } : {}),
      };
      let next: TabItem[];
      if (insertPolicyRef.current === 'insert-next') {
        const currentKey = stateRef.current.activeKey;
        const currentIdx = prev.findIndex((t) => t.key === currentKey);
        next = [...prev];
        next.splice(currentIdx + 1, 0, newTab);
      } else {
        next = [...prev, newTab];
      }
      // Evict tab based on policy if exceeding max
      if (next.length > maxCount) {
        const idx = pickEvictIdx(next);
        if (idx >= 0) {
          const [evicted] = next.splice(idx, 1);
          onEvictRef.current?.([evicted], 'overflow');
        }
      }
      setTabs(next);
      setActiveKey(key);
    },
    [maxCount],
  );

  // When maxCount decreases, trim excess tabs immediately
  const previousMaxCountRef = useRef(maxCount);
  useEffect(() => {
    const limitReduced = maxCount < previousMaxCountRef.current;
    previousMaxCountRef.current = maxCount;
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    if (currentTabs.length <= maxCount) return;
    const next = [...currentTabs];
    const evicted: TabItem[] = [];
    while (next.length > maxCount) {
      const idx = pickEvictIdx(next);
      if (idx < 0) break;
      evicted.push(...next.splice(idx, 1));
    }
    setTabs(next);
    if (!next.some((t) => t.key === currentActive)) {
      setActiveKey('/');
    }
    if (evicted.length > 0) onEvictRef.current?.(evicted, limitReduced ? 'limit-reduced' : 'overflow');
  }, [maxCount]);

  // setActiveKey 时同步更新 lastUsedAt
  const activateTab = useCallback((key: string) => {
    setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, lastUsedAt: Date.now() } : t)));
    setActiveKey(key);
  }, []);

  // 动态更新某个标签页的标题/图标（非菜单路由由页面加载数据后回写）
  const setTabMeta = useCallback((key: string, meta: { title?: string; icon?: string }) => {
    // 标签尚未创建（页面 effect 先于布局 addTab effect）：暂存，待 addTab 时应用
    if (!stateRef.current.tabs.some((t) => t.key === key)) {
      const prevPending = pendingMetaRef.current.get(key) ?? {};
      pendingMetaRef.current.set(key, { title: meta.title ?? prevPending.title, icon: meta.icon ?? prevPending.icon });
      return;
    }
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.key === key);
      if (idx < 0) return prev;
      const t = prev[idx];
      const nextTitle = meta.title ?? t.title;
      const nextIcon = meta.icon ?? t.icon;
      if (nextTitle === t.title && nextIcon === t.icon) return prev;
      const next = [...prev];
      next[idx] = { ...t, title: nextTitle, icon: nextIcon };
      return next;
    });
  }, []);

  const removeTab = useCallback((key: string) => {
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    const result = closeTabs(
      currentTabs,
      currentActive,
      { scope: 'one', key },
      {
        keyOf: tabKeyOf,
        isClosable: tabIsClosable,
      },
    );
    if (result.removed.length === 0) return;
    setTabs(result.tabs);
    setActiveKey(result.activeKey ?? '/');
  }, []);

  const closeOthers = useCallback((key: string) => {
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    if (!currentTabs.some((tab) => tab.key === key)) return currentActive;
    const result = closeTabs(
      currentTabs,
      currentActive,
      { scope: 'others', key },
      {
        keyOf: tabKeyOf,
        isClosable: tabIsClosable,
      },
    );
    setTabs(result.tabs);
    setActiveKey(key);
    return key;
  }, []);

  const closeLeft = useCallback((key: string) => {
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    if (!currentTabs.some((t) => t.key === key)) return currentActive;
    const result = closeTabs(
      currentTabs,
      currentActive,
      { scope: 'left', key },
      {
        keyOf: tabKeyOf,
        isClosable: tabIsClosable,
      },
    );
    const nextActive = result.tabs.some((t) => t.key === currentActive) ? currentActive : key;
    setTabs(result.tabs);
    setActiveKey(nextActive);
    return nextActive;
  }, []);

  const closeRight = useCallback((key: string) => {
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    if (!currentTabs.some((t) => t.key === key)) return currentActive;
    const result = closeTabs(
      currentTabs,
      currentActive,
      { scope: 'right', key },
      {
        keyOf: tabKeyOf,
        isClosable: tabIsClosable,
      },
    );
    const nextActive = result.tabs.some((t) => t.key === currentActive) ? currentActive : key;
    setTabs(result.tabs);
    setActiveKey(nextActive);
    return nextActive;
  }, []);

  const closeAll = useCallback(() => {
    const { tabs: currentTabs, activeKey: currentActive } = stateRef.current;
    // 首页与固定页签（closable=false）与关闭其他 / 左右侧一致，保留不关闭
    const result = closeTabs(
      currentTabs,
      currentActive,
      { scope: 'all' },
      {
        keyOf: tabKeyOf,
        isClosable: tabIsClosable,
      },
    );
    setTabs(result.tabs);
    setActiveKey('/');
  }, []);

  const reorderTabs = useCallback((fromKey: string, toKey: string) => {
    setTabs((prev) =>
      reorderTabList(prev, fromKey, toKey, {
        keyOf: tabKeyOf,
        // 禁止跨区段拖拽：pinned ↔ regular 不可混排；home tab 不可移动
        canMove: (fromTab, toTab) => fromTab.key !== '/' && toTab.key !== '/' && !!fromTab.pinned === !!toTab.pinned,
      }),
    );
  }, []);

  const pinTab = useCallback((key: string) => {
    setTabs((prev) => sortTabs(prev.map((t) => (t.key === key ? { ...t, pinned: true, closable: false } : t))));
  }, []);

  const unpinTab = useCallback((key: string) => {
    setTabs((prev) => sortTabs(prev.map((t) => (t.key === key ? { ...t, pinned: false, closable: true } : t))));
  }, []);

  return {
    tabs,
    activeKey,
    setActiveKey: activateTab,
    addTab,
    setTabMeta,
    removeTab,
    closeOthers,
    closeLeft,
    closeRight,
    closeAll,
    reorderTabs,
    pinTab,
    unpinTab,
  };
}
