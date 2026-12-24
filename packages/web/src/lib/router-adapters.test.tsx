import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { RouterDevtoolsHost } from '@/components/RouterDevtools';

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
    subscribe: vi.fn(() => () => {}),
    history: { createHref: (href: string) => href },
  };
  return { router, params: {} as Record<string, string | undefined> };
});

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => mocks.router,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; searchStr: string; hash: string; state: unknown } }) => unknown;
  }) => select({ location: mocks.router.state.location }),
  useParams: () => mocks.params,
}));

import {
  buildLocationHref,
  normalizeSearchString,
  readRouterHistoryKey,
  resolveRouterSearchUpdate,
  searchParamsFromLocation,
  stripRouterInternalState,
  toHistoryState,
} from './router-core';
import { PageRouteProvider, usePageLocation, usePageParams } from './page-route-context';
import { ListPageStateProvider, useListShareHref } from './list-page-state';
import {
  beginEntityRelationNavigation,
  clearEntityRelationNavigation,
  popEntityRelationNavigation,
  registerRelationLocalListSearch,
} from './entity-relation-navigation';
import { useListUrl } from '@/hooks/useListUrl';
import {
  booleanField,
  enumField,
  optionalNumberField,
  optionalStringField,
  stringField,
  usePageSearch,
} from './page-search';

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
      __tempLocation: {},
      __tempKey: 'ignored-temp',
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
  mocks.params = {};
  mocks.router.navigate.mockClear();
  setLocation();
});

describe('router-core', () => {
  it('normalizes search strings and builds native hrefs', () => {
    expect(normalizeSearchString('?a=1&b=2')).toBe('a=1&b=2');
    expect(normalizeSearchString('a=1')).toBe('a=1');
    expect([...searchParamsFromLocation('?a=1&b=2').entries()]).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
    expect(buildLocationHref({ pathname: '/demo', hash: 'section' }, 'x=1')).toBe('/demo?x=1#section');
    expect(buildLocationHref({ pathname: '/demo', hash: '#section' }, '?x=1')).toBe('/demo?x=1#section');
    expect(buildLocationHref({ pathname: '/demo', hash: '' }, '')).toBe('/demo');
    expect(resolveRouterSearchUpdate(new URLSearchParams('foo=1'), '?bar=2')).toBe('bar=2');
    expect(resolveRouterSearchUpdate(new URLSearchParams('foo=1'), () => null)).toBeNull();
  });

  it('strips internal TanStack history state and reads history keys', () => {
    expect(
      stripRouterInternalState({
        key: 'history-key',
        custom: 'value',
        __TSR_key: 'ignored-key',
        __TSR_index: 3,
        __tempLocation: {},
        __tempKey: 'ignored-temp',
      }),
    ).toEqual({ custom: 'value' });
    expect(stripRouterInternalState(null)).toBeNull();
    expect(readRouterHistoryKey({ key: 'history-key' })).toBe('history-key');
    expect(readRouterHistoryKey({ __TSR_key: 'tsr-key' })).toBe('tsr-key');
    expect(readRouterHistoryKey(null)).toBe('default');
    const value = { from: '/demo' };
    expect(toHistoryState(value)).toBe(value);
  });
});

describe('page-route-context', () => {
  it('falls back to router location and params without a snapshot', () => {
    mocks.params = { id: '42' };
    let location: ReturnType<typeof usePageLocation> | undefined;
    let params: ReturnType<typeof usePageParams> | undefined;
    function Probe() {
      location = usePageLocation();
      params = usePageParams();
      return null;
    }
    renderToString(<Probe />);
    expect(location).toEqual({
      pathname: '/demo',
      search: '?foo=1&bar=2',
      hash: '#section',
      state: { custom: 'value' },
      key: 'history-key',
    });
    expect(params).toEqual({ id: '42' });
  });

  it('keeps snapshot location and params for hidden keep-alive pages', () => {
    mocks.params = { id: '42' };
    let location: ReturnType<typeof usePageLocation> | undefined;
    let params: ReturnType<typeof usePageParams> | undefined;
    function Probe() {
      location = usePageLocation();
      params = usePageParams();
      return null;
    }
    const snapshot = {
      pathname: '/other',
      params: { id: '99', extra: 'snap' },
      location: {
        pathname: '/other',
        search: '?old=1',
        hash: '#keep',
        state: { snap: true },
        key: 'snap-key',
      },
    };
    renderToString(
      <PageRouteProvider snapshot={snapshot}>
        <Probe />
      </PageRouteProvider>,
    );
    expect(location).toEqual(snapshot.location);
    expect(params).toEqual(snapshot.params);

    renderToString(
      <PageRouteProvider snapshot={{ ...snapshot, pathname: '/demo' }}>
        <Probe />
      </PageRouteProvider>,
    );
    expect(location).toEqual({
      pathname: '/demo',
      search: '?foo=1&bar=2',
      hash: '#section',
      state: { custom: 'value' },
      key: 'history-key',
    });
    expect(params).toEqual(snapshot.params);
  });
});

const searchSchema = {
  tab: enumField(['all', 'unread'] as const, 'all'),
  page: optionalNumberField({ integer: true, positive: true }),
  keyword: optionalStringField(),
  flag: booleanField(false),
  title: stringField(''),
};

describe('usePageSearch', () => {
  it('parses typed values from flat search params and preserves unknown params on set', () => {
    setLocation({ searchStr: '?page=2&tab=unread&keep=yes&bad=abc&flag=1' });
    let captured: ReturnType<typeof usePageSearch<typeof searchSchema>> | undefined;
    function Probe() {
      captured = usePageSearch(searchSchema);
      return null;
    }
    renderToString(<Probe />);
    expect(captured?.values).toEqual({
      tab: 'unread',
      page: 2,
      keyword: undefined,
      flag: true,
      title: '',
    });
    expect(captured?.has('tab')).toBe(true);
    expect(captured?.has('keyword')).toBe(false);

    captured?.set({ page: 3, keyword: 'hello' }, { replace: true });
    const first = lastNavigateOptions();
    const firstUrl = new URL(first.href, 'http://localhost');
    expect(firstUrl.pathname).toBe('/demo');
    expect(firstUrl.hash).toBe('#section');
    expect(Object.fromEntries(firstUrl.searchParams)).toEqual({
      page: '3',
      tab: 'unread',
      keep: 'yes',
      bad: 'abc',
      flag: '1',
      keyword: 'hello',
    });
    expect(first.replace).toBe(true);

    captured?.set({ page: undefined, tab: undefined, flag: false });
    const secondUrl = new URL(lastNavigateOptions().href, 'http://localhost');
    expect(Object.fromEntries(secondUrl.searchParams)).toEqual({
      keep: 'yes',
      bad: 'abc',
    });

    expect(captured?.set((prev) => ({ page: (prev.page ?? 0) + 1 }))).toBeUndefined();
    const thirdUrl = new URL(lastNavigateOptions().href, 'http://localhost');
    expect(thirdUrl.searchParams.get('page')).toBe('3');

    captured?.clear({ replace: true });
    const cleared = lastNavigateOptions();
    expect(cleared.href).toBe('/demo?keep=yes&bad=abc#section');
    expect(cleared.replace).toBe(true);
  });
});

describe('RouterDevtoolsHost', () => {
  it('renders nothing when the devtools query parameter is absent', () => {
    expect(renderToString(<RouterDevtoolsHost />)).toBe('');
  });
});

describe('local list navigation', () => {
  it('restores submitted list state after an entity relation return and includes it in explicit shares', () => {
    const search = new URLSearchParams({
      'list.filters': JSON.stringify({ keyword: 'member' }),
      'list.page': '2',
      'list.pageSize': '20',
      'list.sortBy': 'createdAt',
    });
    const unregister = registerRelationLocalListSearch('/demo', () => search.toString());
    try {
      beginEntityRelationNavigation(
        { url: '/demo?siteId=2#items', locationKey: 'from', kind: 'detail', pageScrollTop: 0 },
        '/detail/1',
        'account',
        '/demo',
      );
      unregister();
      popEntityRelationNavigation();
      setLocation({ searchStr: '?siteId=2', hash: 'items' });
      let list: ReturnType<typeof useListUrl> | undefined;
      let shareHref = '';
      function Probe() {
        list = useListUrl('list');
        shareHref = useListShareHref();
        return null;
      }
      renderToString(
        <ListPageStateProvider>
          <Probe />
        </ListPageStateProvider>,
      );
      expect(list).toMatchObject({ filters: '{"keyword":"member"}', page: 2, pageSize: 20, sortBy: 'createdAt' });
      expect(shareHref).toBe(`/demo?siteId=2&${search}#items`);
      expect(mocks.router.navigate).not.toHaveBeenCalled();
    } finally {
      unregister();
      clearEntityRelationNavigation();
    }
  });
});
