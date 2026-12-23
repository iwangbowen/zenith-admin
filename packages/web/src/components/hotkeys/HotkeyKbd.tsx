import { useAppHotkeys, useFormatForDisplay, useHotkeyHint } from '@tanstack/react-hotkeys';
import type { AppHotkeyId } from '@/lib/app-hotkeys';

const KBD_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 5px',
  background: 'var(--surface-card)',
  border: '1px solid var(--semi-color-border)',
  borderRadius: 'var(--semi-border-radius-small)',
  fontSize: 11,
  fontFamily: 'inherit',
  color: 'var(--semi-color-text-0)',
  boxShadow: '0 1px 0 var(--semi-color-border)',
  whiteSpace: 'nowrap',
} as const;

/** 展示应用快捷键键帽；`hint` 模式仅在用户按住对应修饰键时出现。 */
export function HotkeyKbd({
  id,
  mode = 'always',
  className,
}: Readonly<{ id: AppHotkeyId; mode?: 'always' | 'hint'; className?: string }>) {
  const all = useAppHotkeys();
  const formatForDisplay = useFormatForDisplay();
  const appHotkey = all[id];
  const hintVisible = useHotkeyHint(appHotkey);
  const binding = appHotkey.hotkey;
  if (!binding) return null;
  if (mode === 'hint' && !hintVisible) return null;
  return (
    <kbd className={className} style={KBD_STYLE}>
      {formatForDisplay(binding)}
    </kbd>
  );
}

export default HotkeyKbd;
