import { parseHotkey, resolvePlatformHotkey, useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys';

/** 由命令面板的独占作用域接管当前绑定，关闭后交还全局壳层。 */
export default function CommandPaletteHotkeys({
  enabled,
  onToggle,
}: Readonly<{ enabled: boolean; onToggle: () => void }>) {
  const toggle = useAppHotkeys()['palette.toggle'];
  const binding = resolvePlatformHotkey(toggle.hotkey);
  // 用户改成 Alt 组合键时，搜索框聚焦也应能关闭面板；单键绑定仍保留默认的输入保护。
  const allowAltInInput = typeof binding === 'string' && parseHotkey(binding).alt;
  useHotkey(toggle, onToggle, { enabled, ignoreInputs: allowAltInInput ? false : 'auto' });
  return null;
}
