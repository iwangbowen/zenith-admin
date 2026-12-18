import { describe, expect, it } from 'vitest';
import { findAppHotkeyConflicts } from '@tanstack/react-hotkeys';
import { appHotkeys } from './app-hotkeys';

const ALLOWED_CONFLICT_PAIRS = new Set([
  ['fileManager.clearSelection', 'layout.exitContentFullscreen'].sort().join('|'),
  ['formDesigner.clearSelection', 'layout.exitContentFullscreen'].sort().join('|'),
]);

describe('appHotkeys registry', () => {
  it('declares name and group metadata for every app hotkey', () => {
    for (const [id, hotkey] of Object.entries(appHotkeys)) {
      expect(hotkey.meta?.name, `${id} 缺少 meta.name`).toBeTruthy();
      expect(hotkey.meta?.group, `${id} 缺少 meta.group`).toBeTruthy();
    }
  });

  it('only contains the intentional Escape overlaps with the global shell', () => {
    const conflicts = findAppHotkeyConflicts(appHotkeys);
    expect(conflicts.length).toBeGreaterThan(0);
    for (const conflict of conflicts) {
      expect(ALLOWED_CONFLICT_PAIRS.has(conflict.ids.slice().sort().join('|')), conflict.ids.join(' <-> ')).toBe(true);
    }
  });
});
