import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

const mocks = vi.hoisted(() => {
  const router = {
    state: {
      location: {
        pathname: '/',
        searchStr: '',
        hash: '',
        state: null as unknown,
      },
    },
    navigate: vi.fn(async (_options: unknown) => undefined),
  };
  return { router };
});

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => mocks.router,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; searchStr: string; hash: string; state: unknown } }) => unknown;
  }) => select({ location: mocks.router.state.location }),
}));

import { resolveRouterSearchUpdate } from '@/lib/router-core';
import { useReplaceRouterSearch } from './useReplaceRouterSearch';
import { useUrlTabState } from './useUrlTabState';
import { useUrlSelectionParams, useUrlSelectionState } from './useUrlSelectionState';
import { buildDeepLinkNextSearch, collectDeepLinkParams, parseListDeepLinkId } from './useListDeepLink';

function setLocation(overrides: Partial<{ pathname: string; searchStr: string; hash: string; state: unknown }> = {}) {
  mocks.router.state.location = {
    pathname: '/demo',
    searchStr: '?foo=1&bar=2',
    hash: 'section',
    state: {
      key: 'history-key',
      custom: 'value',
      __TSR_key: 'ignored-key',
      __TSR_index: 3,
    },
    ...overrides,
  };
}

function lastNavigateOptions() {
  const call = mocks.router.navigate.mock.calls.at(-1)?.[0] as
    | {
        href: string;
        replace?: boolean;
        state?: unknown;
      }
    | undefined;
  if (!call) throw new Error('navigate was not called');
  return call;
}

beforeEach(() => {
  mocks.router.navigate.mockClear();
  setLocation();
});

describe('resolveRouterSearchUpdate', () => {
  it('normalizes string / URLSearchParams / updater inputs', () => {
    const prev = new URLSearchParams('foo=1');
    expect(resolveRouterSearchUpdate(prev, '?page=2')).toBe('page=2');
    expect(resolveRouterSearchUpdate(prev, new URLSearchParams('x=1&y=2'))).toBe('x=1&y=2');
    expect(
      resolveRouterSearchUpdate(prev, (current) => {
        current.set('page', '3');
        return current;
      }),
    ).toBe('foo=1&page=3');
    expect(resolveRouterSearchUpdate(prev, () => null)).toBeNull();
  });
});

describe('useReplaceRouterSearch', () => {
  it('replaces search with latest location, hash and stripped business state', () => {
    let replaceSearch: ReturnType<typeof useReplaceRouterSearch> | undefined;
    function Probe() {
      replaceSearch = useReplaceRouterSearch();
      return null;
    }
    renderToString(<Probe />);

    replaceSearch?.('?page=2');
    const first = lastNavigateOptions();
    expect(first.href).toBe('/demo?page=2#section');
    expect(first.replace).toBe(true);
    expect(first.state).toEqual({ custom: 'value' });

    replaceSearch?.(new URLSearchParams('x=1'), { replace: false });
    const second = lastNavigateOptions();
    expect(second.href).toBe('/demo?x=1#section');
    expect(second.replace).toBe(false);

    replaceSearch?.((prev) => {
      prev.delete('foo');
      prev.set('x', '9');
      return prev;
    });
    expect(lastNavigateOptions().href).toBe('/demo?bar=2&x=9#section');

    const before = mocks.router.navigate.mock.calls.length;
    replaceSearch?.(() => null);
    replaceSearch?.('?page=3', { pathname: '/inactive-tab' });
    replaceSearch?.((current) => current, { pathname: '/demo' });
    expect(mocks.router.navigate.mock.calls.length).toBe(before);

    replaceSearch?.('?page=4', { state: null });
    expect(lastNavigateOptions().state).toBeUndefined();
  });
});

describe('useUrlTabState', () => {
  it('restores a valid tab and falls back to the default for invalid values', () => {
    setLocation({ searchStr: '?tab=unread&keep=yes' });
    let captured: ReturnType<typeof useUrlTabState<'all' | 'unread'>> | undefined;
    function Probe() {
      captured = useUrlTabState(['all', 'unread'] as const, 'all');
      return null;
    }
    renderToString(<Probe />);
    expect(captured?.[0]).toBe('unread');
    expect(typeof captured?.[1]).toBe('function');

    setLocation({ searchStr: '?tab=bogus' });
    renderToString(<Probe />);
    expect(captured?.[0]).toBe('all');
  });
});

describe('useUrlSelectionState', () => {
  it('restores selected values and reads multi-param selections', () => {
    setLocation({ searchStr: '?dict=5&site=1&other=x' });
    let single: ReturnType<typeof useUrlSelectionState> | undefined;
    let multi: ReturnType<typeof useUrlSelectionParams<'site' | 'channel'>> | undefined;
    function Probe() {
      single = useUrlSelectionState('dict');
      multi = useUrlSelectionParams(['site', 'channel'] as const);
      return null;
    }
    renderToString(<Probe />);
    expect(single?.[0]).toBe('5');
    expect(multi?.[0]).toEqual({ site: '1', channel: null });

    setLocation({ searchStr: '?other=x' });
    renderToString(<Probe />);
    expect(single?.[0]).toBeNull();
    expect(multi?.[0]).toEqual({ site: null, channel: null });
  });
});

describe('useListDeepLink helpers', () => {
  it('accepts only positive safe decimal identifiers for detail links', () => {
    expect(parseListDeepLinkId('123')).toBe(123);
    for (const value of [undefined, '', '0', '-1', '01', '1e2', '1.2', '9007199254740992']) {
      expect(parseListDeepLinkId(value)).toBeUndefined();
    }
  });

  it('collects declared keys and builds the next search while preserving unrelated params', () => {
    const params = new URLSearchParams('memberKeyword=alice&tag=vip&empty=');
    expect(collectDeepLinkParams(params, ['memberKeyword', 'tag', 'empty'])).toEqual({
      memberKeyword: 'alice',
      tag: 'vip',
    });
    expect(buildDeepLinkNextSearch(params, ['memberKeyword', 'tag'], { tab: 'dispatches' })).toBe(
      'empty=&tab=dispatches',
    );
    expect(collectDeepLinkParams(new URLSearchParams(''), ['memberKeyword'])).toEqual({});
    expect(buildDeepLinkNextSearch(params, ['missing'])).toBe('memberKeyword=alice&tag=vip&empty=');
  });
});
