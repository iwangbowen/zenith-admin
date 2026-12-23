import { describe, expect, it } from 'vitest';
import { closeTabs, computeClosableFlags, reorderTabList, tabCloseTarget } from './tab-list';

interface Item {
  key: string;
  closable?: boolean;
}

const keyOf = (tab: Item) => tab.key;
const isClosable = (tab: Item) => tab.closable !== false;

function keys(items: readonly Item[]): string[] {
  return items.map((item) => item.key);
}

describe('tab-list closeTabs', () => {
  it('closes active tab to the right neighbor first, then falls back to the left', () => {
    const tabs: Item[] = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(closeTabs(tabs, 'b', { scope: 'one', key: 'b' }, { keyOf }).activeKey).toBe('c');
    expect(closeTabs(tabs, 'c', { scope: 'one', key: 'c' }, { keyOf }).activeKey).toBe('b');
    expect(closeTabs(tabs, 'a', { scope: 'one', key: 'a' }, { keyOf }).activeKey).toBe('b');
  });

  it('supports left-first preference and closing an inactive tab keeps active key', () => {
    const tabs: Item[] = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(closeTabs(tabs, 'b', { scope: 'one', key: 'b' }, { keyOf, prefer: 'left' }).activeKey).toBe('a');
    const inactive = closeTabs(tabs, 'b', { scope: 'one', key: 'a' }, { keyOf });
    expect(inactive.activeKey).toBe('b');
    expect(keys(inactive.removed)).toEqual(['a']);
  });

  it('returns null active key when the last tab is closed and no-op for missing key', () => {
    const tabs: Item[] = [{ key: 'a' }];
    const closed = closeTabs(tabs, 'a', { scope: 'one', key: 'a' }, { keyOf });
    expect(closed.tabs).toEqual([]);
    expect(closed.activeKey).toBeNull();
    const noop = closeTabs(tabs, 'a', { scope: 'one', key: 'missing' }, { keyOf });
    expect(keys(noop.tabs)).toEqual(['a']);
    expect(noop.removed).toEqual([]);
    expect(noop.activeKey).toBe('a');
  });

  it('preserves non-closable tabs for others / left / right / all scopes', () => {
    const tabs: Item[] = [
      { key: 'home', closable: false },
      { key: 'pinned', closable: false },
      { key: 'a' },
      { key: 'b' },
      { key: 'c' },
    ];
    const others = closeTabs(tabs, 'b', { scope: 'others', key: 'b' }, { keyOf, isClosable });
    expect(keys(others.tabs)).toEqual(['home', 'pinned', 'b']);
    expect(keys(others.removed)).toEqual(['a', 'c']);

    const left = closeTabs(tabs, 'a', { scope: 'left', key: 'b' }, { keyOf, isClosable });
    expect(keys(left.tabs)).toEqual(['home', 'pinned', 'b', 'c']);
    expect(left.activeKey).toBe('b');

    const right = closeTabs(tabs, 'c', { scope: 'right', key: 'b' }, { keyOf, isClosable });
    expect(keys(right.tabs)).toEqual(['home', 'pinned', 'a', 'b']);
    expect(right.activeKey).toBe('b');

    const all = closeTabs(tabs, 'c', { scope: 'all' }, { keyOf, isClosable });
    expect(keys(all.tabs)).toEqual(['home', 'pinned']);
    expect(all.activeKey).toBe('pinned');
  });

  it('closes all tabs and clears active key when every tab is closable', () => {
    const tabs: Item[] = [{ key: 'a' }, { key: 'b' }];
    const all = closeTabs(tabs, 'b', { scope: 'all' }, { keyOf });
    expect(all.tabs).toEqual([]);
    expect(all.activeKey).toBeNull();
    expect(keys(all.removed)).toEqual(['a', 'b']);
  });

  it('keeps active key when it survives closeLeft/closeRight', () => {
    const tabs: Item[] = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }];
    expect(closeTabs(tabs, 'd', { scope: 'left', key: 'c' }, { keyOf }).activeKey).toBe('d');
    const closedActive = closeTabs(tabs, 'a', { scope: 'left', key: 'c' }, { keyOf });
    expect(closedActive.activeKey).toBe('c');
    expect(keys(closedActive.tabs)).toEqual(['c', 'd']);
  });

  it('supports numeric keys', () => {
    const tabs = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const result = closeTabs(tabs, 2, { scope: 'one', key: 2 }, { keyOf: (tab) => tab.id });
    expect(result.tabs.map((tab) => tab.id)).toEqual([1, 3]);
    expect(result.activeKey).toBe(3);
  });
});

describe('tab-list computeClosableFlags', () => {
  it('computes closable availability in one pass', () => {
    const flags = computeClosableFlags(
      [
        { key: 'home', closable: false },
        { key: 'a', closable: true },
        { key: 'b', closable: true },
      ],
      (tab) => tab.closable,
    );
    expect(flags).toEqual([
      { hasClosableLeft: false, hasClosableRight: true, hasClosableOthers: true, hasAnyClosable: true },
      { hasClosableLeft: false, hasClosableRight: true, hasClosableOthers: true, hasAnyClosable: true },
      { hasClosableLeft: true, hasClosableRight: false, hasClosableOthers: true, hasAnyClosable: true },
    ]);
  });

  it('returns all-false flags when nothing is closable', () => {
    expect(computeClosableFlags([{ key: 'home' }], () => false)).toEqual([
      { hasClosableLeft: false, hasClosableRight: false, hasClosableOthers: false, hasAnyClosable: false },
    ]);
  });
});

describe('tabCloseTarget', () => {
  it('maps semantic context-menu actions to closeTabs scopes', () => {
    expect(tabCloseTarget('close', 'b')).toEqual({ scope: 'one', key: 'b' });
    expect(tabCloseTarget('closeOthers', 'b')).toEqual({ scope: 'others', key: 'b' });
    expect(tabCloseTarget('closeLeft', 'b')).toEqual({ scope: 'left', key: 'b' });
    expect(tabCloseTarget('closeRight', 'b')).toEqual({ scope: 'right', key: 'b' });
    expect(tabCloseTarget('closeAll', 'b')).toEqual({ scope: 'all' });
  });
});

describe('tab-list reorderTabList', () => {
  it('moves a tab to the target position and returns original reference on no-op', () => {
    const tabs: Item[] = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(keys(reorderTabList(tabs, 'a', 'c', { keyOf }))).toEqual(['b', 'c', 'a']);
    expect(keys(reorderTabList(tabs, 'c', 'a', { keyOf }))).toEqual(['c', 'a', 'b']);
    expect(reorderTabList(tabs, 'a', 'a', { keyOf })).toBe(tabs);
    expect(reorderTabList(tabs, 'missing', 'a', { keyOf })).toBe(tabs);
  });

  it('respects canMove constraints', () => {
    const tabs: Item[] = [{ key: 'home', closable: false }, { key: 'a' }, { key: 'b' }];
    const reordered = reorderTabList(tabs, 'home', 'b', {
      keyOf,
      canMove: (from, to) => from.key !== 'home' && to.key !== 'home',
    });
    expect(reordered).toBe(tabs);
    expect(
      keys(
        reorderTabList(tabs, 'b', 'a', {
          keyOf,
          canMove: (from, to) => from.key !== 'home' && to.key !== 'home',
        }),
      ),
    ).toEqual(['home', 'b', 'a']);
  });
});
