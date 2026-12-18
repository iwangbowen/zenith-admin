import type { CustomHotkeys, Hotkey } from '@tanstack/react-hotkeys';
import type { CustomHotkeyOverrides } from '@zenith/shared/preferences';

/** 服务端偏好中的字符串覆盖 → TanStack Provider 需要的自定义快捷键表（非法值由 Provider 忽略）。 */
export function storedToCustomHotkeys(stored: CustomHotkeyOverrides): CustomHotkeys {
  const custom: Record<string, Hotkey | null> = {};
  for (const [id, value] of Object.entries(stored)) {
    if (value === null) custom[id] = null;
    else custom[id] = value as Hotkey;
  }
  return custom as CustomHotkeys;
}

/** TanStack 自定义快捷键表 → 可持久化的服务端偏好（当前仅保留单段组合键与取消绑定）。 */
export function customHotkeysToStored(custom: CustomHotkeys): CustomHotkeyOverrides {
  const stored: CustomHotkeyOverrides = {};
  for (const [id, value] of Object.entries(custom)) {
    if (value === null || typeof value === 'string') stored[id] = value;
  }
  return stored;
}
