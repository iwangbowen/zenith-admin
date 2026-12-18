import { useAppHotkeys, useFormatForAria, useFormatForDisplay } from '@tanstack/react-hotkeys';
import type { AppHotkeyId } from '@/lib/app-hotkeys';

/** 读取应用快捷键当前生效绑定的展示文本（已按平台 / 键盘布局格式化）。 */
export function useHotkeyLabel(id: AppHotkeyId): string {
  const all = useAppHotkeys();
  const formatForDisplay = useFormatForDisplay();
  const binding = all[id].hotkey;
  return binding ? formatForDisplay(binding) : '';
}

/** 读取 aria-keyshortcuts 格式的绑定（未注册 / 不可用 / 多步序列返回 undefined）。 */
export function useHotkeyAria(id: AppHotkeyId): string | undefined {
  const all = useAppHotkeys();
  const formatForAria = useFormatForAria();
  return formatForAria(all[id].hotkey);
}
