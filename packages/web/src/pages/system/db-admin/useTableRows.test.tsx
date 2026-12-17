import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbAdminBrowseCriteria, DbAdminBrowseRows, DbAdminTableRows } from '@zenith/shared/ops';
import { DATA_GRID_ROW_VERSION } from '@/components/data-grid';
import {
  ApiRecorder,
  createRequestMock,
  createTestQueryClient,
  createWrapper,
  type RecordedCall,
} from '@/test-utils/query-harness';
import { request } from '@/utils/request';
import {
  attachRowVersions,
  DB_ADMIN_TRUNCATED_COLUMNS,
  isCellTruncated,
  normalizeTableBrowseResult,
  prepareTableBrowseResult,
  truncatedColumnsOf,
  useTableRows,
} from './useTableRows';
import { SCROLL_BATCH_SIZE } from './table-workspace';

const api = new ApiRecorder();
const postSignals: Array<AbortSignal | undefined> = [];
vi.mock('@/utils/request', () => {
  const mock = createRequestMock(() => api);
  return {
    request: {
      ...mock,
      post: vi.fn((url: string, body?: unknown, opts?: { signal?: AbortSignal }) => {
        postSignals.push(opts?.signal);
        return mock.post(url, body, opts as Parameters<typeof mock.post>[2]);
      }),
    },
  };
});

const BROWSE_URL = '/api/db-admin/tables/public/orders/browse';
const COUNT_URL = '/api/db-admin/tables/public/orders/browse-count';

const NO_CRITERIA: DbAdminBrowseCriteria = {};

function rowMeta(row: Record<string, unknown>): Record<PropertyKey, unknown> {
  return row as Record<PropertyKey, unknown>;
}

function browseRows(overrides: Partial<DbAdminBrowseRows> = {}): DbAdminBrowseRows {
  return {
    list: [],
    rowVersions: [],
    total: null,
    page: 1,
    pageSize: 200,
    hasMore: false,
    nextCursor: null,
    truncatedCells: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => {
  api.reset();
  postSignals.length = 0;
  vi.mocked(request.post).mockClear();
});

describe('table browse result normalization', () => {
  it('keeps old DbAdminTableRows response compatible and infers hasMore from total', () => {
    const oldResponse: DbAdminTableRows = {
      list: [{ id: 1 }, { id: 2 }],
      rowVersions: ['v1', null],
      total: 30,
      page: 1,
      pageSize: 20,
    };
    const normalized = normalizeTableBrowseResult(oldResponse, 1, 20);
    expect(normalized).toEqual({
      list: oldResponse.list,
      rowVersions: ['v1', null],
      total: 30,
      page: 1,
      pageSize: 20,
      hasMore: true,
      nextCursor: null,
      truncatedCells: [],
    });
    expect(normalizeTableBrowseResult({ ...oldResponse, total: 2 }, 1, 20).hasMore).toBe(false);
  });

  it('supports null total, cursor fields and array / legacy map truncatedCells', () => {
    const normalized = normalizeTableBrowseResult(browseRows({
      list: [{ id: 1 }, { id: 2 }],
      rowVersions: ['v1', 'v2'],
      total: null,
      hasMore: true,
      nextCursor: 'cursor-2',
      truncatedCells: [
        { row: 1, column: 'payload' },
        { row: 1, column: 'payload' },
        { row: 0, column: 'note' },
      ],
    }), 1, 200);
    expect(normalized.total).toBeNull();
    expect(normalized.hasMore).toBe(true);
    expect(normalized.nextCursor).toBe('cursor-2');
    expect(normalized.truncatedCells).toEqual([
      { row: 1, column: 'payload' },
      { row: 1, column: 'payload' },
      { row: 0, column: 'note' },
    ]);

    const legacyMap = normalizeTableBrowseResult({
      ...browseRows(),
      truncatedCells: { 0: ['note', 'payload'], bad: ['x'] },
    } as unknown as DbAdminBrowseRows, 1, 200);
    expect(legacyMap.truncatedCells).toEqual([
      { row: 0, column: 'note' },
      { row: 0, column: 'payload' },
    ]);
  });

  it('attaches row version and truncated columns symbols to every row', () => {
    const rows = prepareTableBrowseResult(browseRows({
      list: [{ id: 1, payload: 'a' }, { id: 2, payload: 'b' }],
      rowVersions: ['v1', 'v2'],
      truncatedCells: [
        { row: 1, column: 'payload' },
        { row: 1, column: 'payload' },
      ],
    }), 1, 200);
    expect(rowMeta(rows.list[0])[DATA_GRID_ROW_VERSION]).toBe('v1');
    expect(rowMeta(rows.list[1])[DATA_GRID_ROW_VERSION]).toBe('v2');
    expect(rowMeta(rows.list[0])[DB_ADMIN_TRUNCATED_COLUMNS]).toEqual([]);
    expect(rowMeta(rows.list[1])[DB_ADMIN_TRUNCATED_COLUMNS]).toEqual(['payload']);
    expect(truncatedColumnsOf(rows.list[1])).toEqual(['payload']);
    expect(isCellTruncated(rows.list[1], 'payload')).toBe(true);
    expect(isCellTruncated(rows.list[0], 'payload')).toBe(false);
    expect(truncatedColumnsOf(null)).toEqual([]);
  });

  it('attaches fresh metadata arrays without mutating input rows', () => {
    const original = { id: 1, payload: 'preview' };
    const attached = attachRowVersions(normalizeTableBrowseResult(browseRows({
      list: [original],
      rowVersions: [null],
    }), 1, 200));
    expect(attached.list[0]).not.toBe(original);
    expect(original).toEqual({ id: 1, payload: 'preview' });
    expect(Object.getOwnPropertySymbols(attached.list[0])).toHaveLength(2);
  });
});

describe('useTableRows scroll browsing', () => {
  it('uses nextCursor for continuous batches and falls back to page when keyless nextCursor is null', async () => {
    const responses = [
      browseRows({
        list: [{ id: 1 }, { id: 2 }],
        rowVersions: ['v1', 'v2'],
        hasMore: true,
        nextCursor: 'cursor-2',
      }),
      browseRows({
        list: [{ id: 3 }],
        rowVersions: ['v3'],
        page: 2,
        hasMore: true,
        nextCursor: null,
      }),
      browseRows({
        list: [{ id: 4 }],
        rowVersions: ['v4'],
        page: 3,
        hasMore: false,
        nextCursor: null,
      }),
    ];
    let index = 0;
    api.on('POST', BROWSE_URL, () => responses[index++]);
    const qc = createTestQueryClient();
    const hook = renderHook(() => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'scroll',
      criteria: NO_CRITERIA,
    }), { wrapper: createWrapper(qc) });

    await waitFor(() => expect(hook.result.current.rows).toHaveLength(2));
    expect(hook.result.current.total).toBeNull();
    expect(hook.result.current.hasMore).toBe(true);
    expect(rowMeta(hook.result.current.rows[0])[DATA_GRID_ROW_VERSION]).toBe('v1');

    act(() => hook.result.current.loadMore?.());
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(3));
    expect(rowMeta(hook.result.current.rows[2])[DATA_GRID_ROW_VERSION]).toBe('v3');

    act(() => hook.result.current.loadMore?.());
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(4));
    expect(hook.result.current.hasMore).toBe(false);

    expect(api.calls.map((call) => call.body)).toEqual([
      { page: 1, pageSize: SCROLL_BATCH_SIZE, mode: 'scroll' },
      { page: 2, pageSize: SCROLL_BATCH_SIZE, mode: 'scroll', cursor: 'cursor-2' },
      { page: 3, pageSize: SCROLL_BATCH_SIZE, mode: 'scroll' },
    ]);
  });

  it('marks the 5000 row cap as limitReached and stops loading more', async () => {
    const hugeList = Array.from({ length: 5000 }, (_, id) => ({ id }));
    api.on('POST', BROWSE_URL, browseRows({
      list: hugeList,
      rowVersions: hugeList.map((row) => `v-${row.id}`),
      hasMore: true,
      nextCursor: 'still-more',
    }));
    const qc = createTestQueryClient();
    const hook = renderHook(() => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'scroll',
      criteria: NO_CRITERIA,
    }), { wrapper: createWrapper(qc) });

    await waitFor(() => expect(hook.result.current.rows).toHaveLength(5000));
    expect(hook.result.current.hasMore).toBe(false);
    expect(hook.result.current.limitReached).toBe(true);
    act(() => hook.result.current.loadMore?.());
    await Promise.resolve();
    expect(api.countOf('POST', BROWSE_URL)).toBe(1);
  });

  it('aborts the in-flight scroll request and ignores stale response after criteria change', async () => {
    const first = deferred<DbAdminBrowseRows>();
    const signals: Array<AbortSignal | undefined> = [];
    api.on('POST', BROWSE_URL, (call: RecordedCall) => {
      const body = call.body as { search?: string; page: number } & Record<string, unknown>;
      signals.push(postSignals[postSignals.length - 1]);
      if (body.search === 'old') return first.promise;
      return browseRows({
        list: [{ id: 9 }],
        rowVersions: ['v9'],
        page: 1,
        hasMore: false,
        nextCursor: null,
      });
    });
    const qc = createTestQueryClient();
    const hook = renderHook(({ criteria }: { criteria: DbAdminBrowseCriteria }) => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'scroll',
      criteria,
    }), { wrapper: createWrapper(qc), initialProps: { criteria: { search: 'old' } } });

    await waitFor(() => expect(signals).toHaveLength(1));
    const firstSignal = signals[0];
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(firstSignal?.aborted).toBe(false);

    hook.rerender({ criteria: { search: 'new' } });
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
    expect(firstSignal?.aborted).toBe(true);
    expect(hook.result.current.rows[0].id).toBe(9);

    await act(async () => {
      first.resolve(browseRows({ list: [{ id: 1 }], rowVersions: ['v1'] }));
      await Promise.resolve();
    });
    expect(hook.result.current.rows[0].id).toBe(9);
  });

  it('reuses loaded rows when disabled and re-enabled with the same criteria', async () => {
    api.on('POST', BROWSE_URL, browseRows({ list: [{ id: 1 }], rowVersions: ['v1'] }));
    const qc = createTestQueryClient();
    const hook = renderHook(({ enabled }: { enabled: boolean }) => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled,
      view: 'scroll',
      criteria: NO_CRITERIA,
    }), { wrapper: createWrapper(qc), initialProps: { enabled: true } });
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
    expect(api.countOf('POST', BROWSE_URL)).toBe(1);

    hook.rerender({ enabled: false });
    hook.rerender({ enabled: true });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.rows).toHaveLength(1);
    expect(api.countOf('POST', BROWSE_URL)).toBe(1);
  });
});

describe('useTableRows pagination and exact count', () => {
  it('does not auto count; loads exact total on demand and reuses criteria cache', async () => {
    api.on('POST', BROWSE_URL, (call: RecordedCall) => {
      const body = call.body as { search?: string; page: number };
      return browseRows({
        list: [{ id: body.page }],
        rowVersions: [`v-${body.search ?? 'all'}-${body.page}`],
        page: body.page,
        pageSize: 20,
        hasMore: body.page === 1,
        nextCursor: null,
        total: null,
      });
    });
    api.on('POST', COUNT_URL, (call: RecordedCall) => {
      const body = call.body as { search?: string };
      return { total: body.search === 'b' ? 7 : 42 };
    });
    const qc = createTestQueryClient();
    const hook = renderHook(({ criteria }: { criteria: DbAdminBrowseCriteria }) => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'pagination',
      criteria,
    }), { wrapper: createWrapper(qc), initialProps: { criteria: NO_CRITERIA } });

    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
    expect(hook.result.current.total).toBeNull();
    expect(hook.result.current.hasMore).toBe(true);
    expect(hook.result.current.nextPage).toBeTypeOf('function');
    expect(api.countOf('POST', COUNT_URL)).toBe(0);

    let counted: number | null = null;
    await act(async () => { counted = await hook.result.current.countExact(); });
    expect(counted).toBe(42);
    expect(api.calls.find((call) => call.url === COUNT_URL)?.body).toEqual({});
    await waitFor(() => expect(hook.result.current.total).toBe(42));
    expect(api.calls.every((call) => call.url !== BROWSE_URL || (call.body as { mode?: string }).mode === 'page')).toBe(true);

    hook.rerender({ criteria: { search: 'b' } });
    await waitFor(() => expect(hook.result.current.rows[0].id).toBe(1));
    expect(hook.result.current.page).toBe(1);
    expect(hook.result.current.total).toBeNull();
    expect(api.countOf('POST', COUNT_URL)).toBe(1);

    await act(async () => { counted = await hook.result.current.countExact(); });
    expect(counted).toBe(7);
    await waitFor(() => expect(hook.result.current.total).toBe(7));
    const countCallsAfterB = api.countOf('POST', COUNT_URL);
    expect(api.calls.filter((call) => call.url === COUNT_URL)[1]?.body).toEqual({ search: 'b' });

    hook.rerender({ criteria: NO_CRITERIA });
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
    expect(hook.result.current.total).toBe(42);
    expect(api.countOf('POST', COUNT_URL)).toBe(countCallsAfterB);
  });

  it('keeps jump-page state when total is unknown instead of clamping to a stale known total', async () => {
    api.on('POST', BROWSE_URL, (call: RecordedCall) => {
      const body = call.body as { search?: string; page: number };
      if (!body.search) {
        return {
          list: [{ id: body.page }],
          rowVersions: ['v1'],
          total: 20,
          page: body.page,
          pageSize: 20,
        } satisfies DbAdminTableRows;
      }
      return browseRows({
        list: [{ id: body.page }],
        rowVersions: ['v2'],
        page: body.page,
        pageSize: 20,
        hasMore: true,
        nextCursor: null,
        total: null,
      });
    });
    const qc = createTestQueryClient();
    const hook = renderHook(({ criteria }: { criteria: DbAdminBrowseCriteria }) => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'pagination',
      criteria,
    }), { wrapper: createWrapper(qc), initialProps: { criteria: NO_CRITERIA } });

    await waitFor(() => expect(hook.result.current.total).toBe(20));
    hook.rerender({ criteria: { search: 'unknown' } });
    await waitFor(() => expect(hook.result.current.total).toBeNull());

    act(() => hook.result.current.setPage(4));
    await waitFor(() => expect(hook.result.current.page).toBe(4));
    await waitFor(() => {
      const lastBrowse = [...api.calls].reverse().find((call) => call.url === BROWSE_URL);
      expect(lastBrowse?.body).toMatchObject({ page: 4, pageSize: 20, mode: 'page', search: 'unknown' });
    });
    expect(hook.result.current.page).toBe(4);
    expect(hook.result.current.nextPage).toBeTypeOf('function');
  });

  it('tracks countLoading while counting and hides invalidated count after refresh', async () => {
    api.on('POST', BROWSE_URL, browseRows({
      list: [{ id: 1 }],
      rowVersions: ['v1'],
      page: 1,
      pageSize: 20,
      hasMore: false,
      nextCursor: null,
      total: null,
    }));
    let resolveCount!: (value: { total: number }) => void;
    api.on('POST', COUNT_URL, () => new Promise<{ total: number }>((resolve) => {
      resolveCount = resolve;
    }));
    const qc = createTestQueryClient();
    const hook = renderHook(() => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'pagination',
      criteria: NO_CRITERIA,
    }), { wrapper: createWrapper(qc) });
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));

    let pending: Promise<number | null> | undefined;
    act(() => { pending = hook.result.current.countExact(); });
    await waitFor(() => expect(hook.result.current.countLoading).toBe(true));
    await act(async () => {
      resolveCount({ total: 5 });
      await pending;
    });
    await waitFor(() => expect(hook.result.current.total).toBe(5));
    expect(hook.result.current.countLoading).toBe(false);

    api.on('POST', BROWSE_URL, browseRows({
      list: [{ id: 2 }],
      rowVersions: ['v2'],
      page: 1,
      pageSize: 20,
      hasMore: false,
      nextCursor: null,
      total: null,
    }));
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.total).toBeNull());
    expect(api.countOf('POST', COUNT_URL)).toBe(1);
  });

  it('uses nextPage to advance and attaches truncated columns metadata on page rows', async () => {
    api.on('POST', BROWSE_URL, (call: RecordedCall) => {
      const body = call.body as { page: number };
      return browseRows({
        list: [{ id: body.page, payload: body.page === 2 ? 'full-value' : 'preview' }],
        rowVersions: [`v${body.page}`],
        page: body.page,
        pageSize: 20,
        hasMore: body.page === 1,
        nextCursor: null,
        truncatedCells: body.page === 2 ? [{ row: 0, column: 'payload' }] : [],
      });
    });
    const qc = createTestQueryClient();
    const hook = renderHook(() => useTableRows({
      schema: 'public',
      table: 'orders',
      enabled: true,
      view: 'pagination',
      criteria: NO_CRITERIA,
    }), { wrapper: createWrapper(qc) });
    await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
    expect(hook.result.current.nextPage).toBeTypeOf('function');
    act(() => hook.result.current.nextPage?.());
    expect(hook.result.current.loading).toBe(true);
    await waitFor(() => expect(hook.result.current.rows[0]?.id).toBe(2));
    expect(rowMeta(hook.result.current.rows[0])[DB_ADMIN_TRUNCATED_COLUMNS]).toEqual(['payload']);
    expect(hook.result.current.nextPage).toBeUndefined();
  });
});
