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
  };
  return { router, params: {} as Record<string, string | undefined> };
});

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => mocks.router,
  useRouterState: ({ select }: {
    select: (state: { location: { pathname: string; searchStr: string; hash: string; state: unknown } }) => unknown;
  }) => select({ location: mocks.router.state.location }),
  useParams: () => mocks.params,
}));

import {
  toHistoryState,
  useRawRouterLocation,
  useRawSearchParams,
  useReplaceRawSearch,
} from './router-url-state';
import { PageRouteProvider, usePageLocation, usePageParams } from './page-route-context';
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
  const call = mocks.router.navigate.mock.calls.at(-1)?.[0] as {
    href: string;
    replace?: boolean;
    state?: unknown;
  } | undefined;
  if (!call) throw new Error('navigate was not called');
  return call;
}

beforeEach(() => {
  mocks.params = {};
  mocks.router.navigate.mockClear();
  setLocation();
});

describe('router-url-state', () => {
  it('casts serializable history state without copying', () => {
    const value = { from: '/demo' };
    expect(toHistoryState(value)).toBe(value);
  });

  it('exposes raw location with stripped state and history key', () => {
    let captured: ReturnType<typeof useRawRouterLocation> | undefined;
    function Probe() {
      captured = useRawRouterLocation();
      return null;
    }
    renderToString(<Probe />);

    expect(captured).toMatchObject({
      pathname: '/demo',
      search: 'foo=1&bar=2',
      hash: '#section',
      state: { custom: 'value' },
      key: 'history-key',
    });
    expect([...(captured?.searchParams.entries() ?? [])]).toEqual([['foo', '1'], ['bar', '2']]);

    setLocation({ searchStr: 'inline=1', hash: '', state: null });
    renderToString(<Probe />);
    expect(captured).toMatchObject({
      search: 'inline=1',
      hash: '',
      state: null,
      key: 'default',
    });
  });

  it('reads and writes flat URLSearchParams while preserving path/hash/state', () => {
    let captured: ReturnType<typeof useRawSearchParams> | undefined;
    function Probe() {
      captured = useRawSearchParams();
      return null;
    }
    renderToString(<Probe />);
    expect(captured?.[0].get('foo')).toBe('1');

    captured?.[1]({ page: '2', empty: '' }, { replace: true });
    const first = lastNavigateOptions();
    expect(first.href).toBe('/demo?page=2&empty=#section');
    expect(first.replace).toBe(true);
    expect(first.state).toEqual({ custom: 'value' });

    captured?.[1]((prev) => {
      prev.delete('foo');
      prev.set('page', '3');
      return prev;
    });
    const second = lastNavigateOptions();
    expect(second.href).toBe('/demo?bar=2&page=3#section');
    expect(second.replace).toBeUndefined();
    expect(second.state).toEqual({ custom: 'value' });

    captured?.[1]('?x=1');
    expect(lastNavigateOptions().href).toBe('/demo?x=1#section');

    captured?.[1]({}, { state: { from: 'custom' } });
    const customState = lastNavigateOptions();
    expect(customState.href).toBe('/demo#section');
    expect(customState.state).toEqual({ from: 'custom' });

    captured?.[1]({}, { state: null });
    expect(lastNavigateOptions().state).toBeUndefined();
  });

  it('replaces raw search without losing hash or custom history state', () => {
    let replaceRaw: ReturnType<typeof useReplaceRawSearch> | undefined;
    function Probe() {
      replaceRaw = useReplaceRawSearch();
      return null;
    }
    renderToString(<Probe />);
    replaceRaw?.((prev) => {
      prev.set('x', '9');
      return prev;
    });
    const first = lastNavigateOptions();
    expect(first.href).toBe('/demo?foo=1&bar=2&x=9#section');
    expect(first.replace).toBe(true);
    expect(first.state).toEqual({ custom: 'value' });

    replaceRaw?.('?q=hi');
    expect(lastNavigateOptions().href).toBe('/demo?q=hi#section');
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
    expect(captured?.raw.get('keep')).toBe('yes');
    expect(captured?.raw.get('bad')).toBe('abc');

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

    captured?.setRaw({ raw: 'only' });
    expect(lastNavigateOptions().href).toBe('/demo?raw=only#section');

    captured?.clear({ replace: true });
    const cleared = lastNavigateOptions();
    expect(cleared.href).toBe('/demo#section');
    expect(cleared.replace).toBe(true);
  });
});

describe('RouterDevtoolsHost', () => {
  it('renders nothing when the devtools query parameter is absent', () => {
    expect(renderToString(<RouterDevtoolsHost />)).toBe('');
  });
});
