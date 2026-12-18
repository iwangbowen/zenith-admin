import { useHotkey, useAppHotkeys } from '@tanstack/react-hotkeys';
import type { Dispatch, SetStateAction } from 'react';

// ─── 锁屏快捷键 Alt+L / 侧边栏 toggle Alt+S / 内容全屏 Alt+C / Esc 退出内容全屏 ────
export function useLayoutShortcuts({
  enableShortcuts,
  enableLockScreen,
  hasPassword,
  lock,
  collapsed,
  handleCollapseChange,
  isContentFullscreen,
  setIsContentFullscreen,
}: {
  enableShortcuts: boolean | undefined;
  enableLockScreen: boolean | undefined;
  hasPassword: () => boolean;
  lock: () => void;
  collapsed: boolean;
  handleCollapseChange: (isCollapsed: boolean) => void;
  isContentFullscreen: boolean;
  setIsContentFullscreen: Dispatch<SetStateAction<boolean>>;
}) {
  const appHotkeys = useAppHotkeys();
  const shortcutsEnabled = enableShortcuts ?? true;

  // Esc 退出内容全屏不属于快捷键开关管辖（关闭行为始终可用）；与旧实现一致，输入态不拦截
  useHotkey(appHotkeys['layout.exitContentFullscreen'], () => setIsContentFullscreen(false), {
    enabled: isContentFullscreen,
    ignoreInputs: true,
    preventDefault: false,
    stopPropagation: false,
  });

  useHotkey(appHotkeys['layout.lockScreen'], () => lock(), {
    enabled: () => shortcutsEnabled && (enableLockScreen ?? false) && hasPassword(),
    ignoreInputs: true,
  });

  useHotkey(appHotkeys['layout.toggleSidebar'], () => handleCollapseChange(!collapsed), {
    enabled: shortcutsEnabled,
    ignoreInputs: true,
  });

  useHotkey(appHotkeys['layout.toggleContentFullscreen'], () => setIsContentFullscreen((v) => !v), {
    enabled: shortcutsEnabled,
    ignoreInputs: true,
  });
}
