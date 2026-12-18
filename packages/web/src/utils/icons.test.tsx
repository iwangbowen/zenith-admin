import { describe, it, expect, beforeAll } from 'vitest';
import { ensureLucideIcons, renderLucideIcon } from './icons';
import { renderHook } from '@testing-library/react';
import { useAllIconNames, useLucideIconVersion } from './icons';
import { SEED_MENUS } from '@zenith/shared/seed';
import * as builtinIcons from './builtin-menu-icons';

describe('icons utility (async registry)', () => {
  beforeAll(async () => {
    await ensureLucideIcons();
  });

  it('exposes a newer registry version after loading', () => {
    const { result } = renderHook(() => useLucideIconVersion());
    expect(result.current).toBeGreaterThan(0);
  });

  it('loads registered icon names', () => {
    const { result } = renderHook(() => useAllIconNames());
    expect(Array.isArray(result.current)).toBe(true);
    expect(result.current.length).toBeGreaterThan(0);
  });

  it('keeps seeded menu icons in the lightweight registry', () => {
    const missing = SEED_MENUS.flatMap(menu => menu.icon && !Object.hasOwn(builtinIcons, menu.icon) ? [menu.icon] : []);
    expect(missing).toEqual([]);
  });

  it('should filter out createLucideIcon and *Icon aliases', () => {
    const { result } = renderHook(() => useAllIconNames());
    expect(result.current).not.toContain('createLucideIcon');
    expect(result.current.some((name) => name.endsWith('Icon'))).toBe(false);
  });

  it('renderLucideIcon should return null for unknown icon', () => {
    const el = renderLucideIcon('NonExistentIconXYZ' + Date.now());
    expect(el).toBeNull();
  });
});
