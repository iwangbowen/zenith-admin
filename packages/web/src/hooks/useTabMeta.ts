import { createContext, useContext, useEffect } from 'react';
import { useRouterState } from '@tanstack/react-router';

export interface TabsMetaContextValue {
  enabled: boolean;
  /** 动态设置某个标签页的标题/图标 */
  setTabMeta: (key: string, meta: { title?: string; icon?: string }) => void;
  /** 关闭某个标签页（提交后关闭发起整页等场景） */
  closeTab: (key: string) => void;
}

export const TabsMetaContext = createContext<TabsMetaContextValue | null>(null);

/**
 * 在整页路由（非菜单页面，如工作流业务表单整页）中动态设置当前多页签的标题/图标。
 * 页面加载到数据后调用，会写入当前 location.pathname 对应的标签页（覆盖 pathname 兜底标题、补充图标）。
 */
export function useTabMeta(meta: { title?: string | null; icon?: string | null }) {
  const ctx = useContext(TabsMetaContext);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const title = meta.title ?? undefined;
  const icon = meta.icon ?? undefined;
  useEffect(() => {
    if (!ctx?.enabled) return;
    if (!title && !icon) return;
    ctx.setTabMeta(pathname, { title, icon });
  }, [ctx, pathname, title, icon]);
}
