import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys';

/** 命令面板打开时在独占 scope 内接管 Mod+K，关闭面板后交还全局壳层快捷键。 */
export default function CommandPaletteHotkeys({
  enabled,
  onToggle,
}: Readonly<{ enabled: boolean; onToggle: () => void }>) {
  const appHotkeys = useAppHotkeys();
  useHotkey(appHotkeys['palette.toggle'], onToggle, { enabled });
  return null;
}
