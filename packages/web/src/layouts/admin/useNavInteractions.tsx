import { useCallback, useMemo } from 'react';
import { preloadPageComponent } from '@/lib/shell-prefetch';
import { AdminNavLink, type AdminNavigate } from './navigation';
import type { NavItem } from './utils';

// ─── Render wrappers 与导航交互 ────────────────────────────────────────────
export function useNavInteractions({
  navItems,
  navigate,
  setMobileNavVisible,
  setManualTopKey,
}: {
  navItems: NavItem[];
  navigate: AdminNavigate;
  setMobileNavVisible: (visible: boolean) => void;
  setManualTopKey: (key: string | null) => void;
}) {
  // 预构建 itemKey → isExternal 映射，避免每次 renderWrapper 调用时重复遍历
  const externalNavKeys = useMemo(() => {
    const map = new Set<string>();
    function walk(items: NavItem[]) {
      for (const item of items) {
        if (item.isExternal) map.add(item.itemKey);
        if (item.items) walk(item.items);
      }
    }
    walk(navItems);
    return map;
  }, [navItems]);

  // itemKey → 菜单默认路由参数（menus.query 字段），跳转时拼接 querystring
  const navQueryByKey = useMemo(() => {
    const map = new Map<string, string>();
    function walk(items: NavItem[]) {
      for (const item of items) {
        if (item.query) map.set(item.itemKey, item.query.replace(/^\?/, ''));
        if (item.items) walk(item.items);
      }
    }
    walk(navItems);
    return map;
  }, [navItems]);

  const componentByKey = useMemo(() => {
    const map = new Map<string, string>();
    function walk(items: NavItem[]) {
      for (const item of items) {
        if (item.component) map.set(item.itemKey, item.component);
        if (item.items) walk(item.items);
      }
    }
    walk(navItems);
    return map;
  }, [navItems]);

  const preloadFor = useCallback(
    (key: string) => {
      const component = componentByKey.get(key);
      if (component) preloadPageComponent(component);
    },
    [componentByKey],
  );

  const withMenuQuery = useCallback(
    (key: string) => {
      const query = navQueryByKey.get(key);
      return query ? `${key}?${query}` : key;
    },
    [navQueryByKey],
  );

  const renderWrapper = useCallback(
    (args: { itemElement: React.ReactNode; props: { itemKey?: string | number } }) => {
      const { itemElement, props: itemProps } = args;
      const itemKey = String(itemProps.itemKey ?? '');
      if (!itemKey.startsWith('/')) return itemElement;
      if (externalNavKeys.has(itemKey)) {
        return (
          <a href={itemKey} target="_blank" rel="noopener noreferrer" className="admin-nav-link-wrapper">
            {itemElement}
          </a>
        );
      }
      return (
        <AdminNavLink
          to={withMenuQuery(itemKey)}
          className="admin-nav-link-wrapper"
          onPreload={() => preloadFor(itemKey)}
        >
          {itemElement}
        </AdminNavLink>
      );
    },
    [externalNavKeys, preloadFor, withMenuQuery],
  );

  const renderMobileWrapper = useCallback(
    (args: { itemElement: React.ReactNode; props: { itemKey?: string | number } }) => {
      const { itemElement, props: itemProps } = args;
      const itemKey = String(itemProps.itemKey ?? '');
      if (!itemKey.startsWith('/')) return itemElement;
      if (externalNavKeys.has(itemKey)) {
        return (
          <a
            href={itemKey}
            target="_blank"
            rel="noopener noreferrer"
            className="admin-nav-link-wrapper"
            onClick={() => setMobileNavVisible(false)}
          >
            {itemElement}
          </a>
        );
      }
      return (
        <AdminNavLink
          to={withMenuQuery(itemKey)}
          className="admin-nav-link-wrapper"
          onClick={() => setMobileNavVisible(false)}
          onPreload={() => preloadFor(itemKey)}
        >
          {itemElement}
        </AdminNavLink>
      );
    },
    [externalNavKeys, preloadFor, withMenuQuery, setMobileNavVisible],
  );

  const handleDoubleRailClick = useCallback(
    (item: NavItem) => {
      setManualTopKey(item.itemKey);
      if (item.items?.length) {
        function findFirstLeaf(items: NavItem[]): string | null {
          for (const i of items) {
            if (i.items?.length) {
              const leaf = findFirstLeaf(i.items);
              if (leaf) return leaf;
            } else if (i.itemKey.startsWith('/')) {
              return i.itemKey;
            }
          }
          return null;
        }
        const leaf = findFirstLeaf(item.items);
        if (leaf) navigate(withMenuQuery(leaf));
      } else if (item.itemKey.startsWith('/')) {
        navigate(withMenuQuery(item.itemKey));
      }
    },
    [navigate, withMenuQuery, setManualTopKey],
  );

  const handleMixedTopSelect = useCallback(
    ({ itemKey: key }: { itemKey: string | number }) => {
      const k = String(key);
      setManualTopKey(k);
      const topItem = navItems.find((i) => i.itemKey === k);
      if (topItem?.items?.length) {
        function findFirstLeaf(items: NavItem[]): string | null {
          for (const item of items) {
            if (item.items?.length) {
              const leaf = findFirstLeaf(item.items);
              if (leaf) return leaf;
            } else if (item.itemKey.startsWith('/')) {
              return item.itemKey;
            }
          }
          return null;
        }
        const leaf = findFirstLeaf(topItem.items);
        if (leaf) navigate(withMenuQuery(leaf));
      }
    },
    [navItems, navigate, withMenuQuery, setManualTopKey],
  );

  return { renderWrapper, renderMobileWrapper, handleDoubleRailClick, handleMixedTopSelect };
}
