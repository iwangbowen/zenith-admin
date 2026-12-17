import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_GRID_ROW_VERSION } from '@/components/data-grid';
import { ApiError } from '@/lib/query';
import { ApiRecorder, createRequestMock, createTestQueryClient, createWrapper } from '@/test-utils/query-harness';
import {
  buildDbAdminCellBody,
  canReadDbAdminCell,
  fetchDbAdminCell,
  isDbAdminCellStaleError,
  useDbAdminCell,
} from './useDbAdminCell';

const api = new ApiRecorder();
vi.mock('@/utils/request', () => ({ request: createRequestMock(() => api) }));

const CELL_URL = '/api/db-admin/tables/public/orders/cell';

beforeEach(() => {
  api.reset();
});

describe('db-admin cell helpers', () => {
  it('requires non-empty primary key values and a row version', () => {
    expect(canReadDbAdminCell({ schema: 'public', table: 'orders', pk: { id: 1 }, column: 'payload', version: 'v1' })).toBe(true);
    expect(canReadDbAdminCell({ schema: 'public', table: 'orders', pk: { id: 1 }, column: 'payload', version: '' })).toBe(false);
    expect(canReadDbAdminCell({ schema: 'public', table: 'orders', pk: {}, column: 'payload', version: 'v1' })).toBe(false);
    expect(canReadDbAdminCell({ schema: 'public', table: 'orders', pk: { id: { bad: true } }, column: 'payload', version: 'v1' })).toBe(false);
    expect(canReadDbAdminCell({ schema: 'public', table: 'orders', pk: { id: 1 }, column: null, version: 'v1' })).toBe(false);
  });

  it('builds cloned body with optional version omitted when empty', () => {
    const pk = { tenantId: 7, id: 'a' };
    const body = buildDbAdminCellBody(pk, 'payload', 'v1');
    expect(body).toEqual({ pk: { tenantId: 7, id: 'a' }, column: 'payload', version: 'v1' });
    expect(body.pk).not.toBe(pk);
    expect(buildDbAdminCellBody(pk, 'payload', null)).toEqual({ pk: { tenantId: 7, id: 'a' }, column: 'payload' });
  });

  it('recognizes stale version 409 error only', () => {
    expect(isDbAdminCellStaleError(new ApiError(409, '记录已变更，请刷新表数据'))).toBe(true);
    expect(isDbAdminCellStaleError(new ApiError(400, '读取完整值需要当前记录的主键和版本'))).toBe(false);
    expect(isDbAdminCellStaleError(new Error('409'))).toBe(false);
  });
});

describe('useDbAdminCell', () => {
  it('reads full cell by primary key + row symbol version', async () => {
    api.on('POST', CELL_URL, { value: 'full large payload' });
    const row = {
      id: 7,
      payload: 'preview…',
      [DATA_GRID_ROW_VERSION]: 'version-1',
    };
    const qc = createTestQueryClient();
    const hook = renderHook(() => useDbAdminCell({
      schema: 'public',
      table: 'orders',
      row,
      primaryKey: ['id'],
      column: 'payload',
    }), { wrapper: createWrapper(qc) });

    expect(hook.result.current.ready).toBe(true);
    await waitFor(() => expect(hook.result.current.value).toBe('full large payload'));
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.stale).toBe(false);
    expect(api.calls[0]?.body).toEqual({
      pk: { id: 7 },
      column: 'payload',
      version: 'version-1',
    });
  });

  it('does not request without version or primary key and exposes ready=false', () => {
    const qc = createTestQueryClient();
    const hook = renderHook(() => useDbAdminCell({
      schema: 'public',
      table: 'orders',
      row: { id: 7, payload: 'preview' },
      primaryKey: ['id'],
      column: 'payload',
    }), { wrapper: createWrapper(qc) });

    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.value).toBeUndefined();
    expect(api.countOf('POST', CELL_URL)).toBe(0);
  });

  it('marks stale version 409 without treating it as generic error and reload retries', async () => {
    let attempts = 0;
    api.on('POST', CELL_URL, () => {
      attempts += 1;
      if (attempts === 1) throw new ApiError(409, '记录已变更，请刷新表数据');
      return { value: 'fresh value' };
    });
    const qc = createTestQueryClient();
    const hook = renderHook(() => useDbAdminCell({
      schema: 'public',
      table: 'orders',
      pk: { id: 7 },
      column: 'payload',
      version: 'old-version',
    }), { wrapper: createWrapper(qc) });

    await waitFor(() => expect(hook.result.current.stale).toBe(true));
    expect(hook.result.current.error).toBe('记录已变更，请刷新表数据');
    expect(hook.result.current.loading).toBe(false);

    hook.result.current.reload();
    await waitFor(() => expect(hook.result.current.value).toBe('fresh value'));
    await waitFor(() => expect(hook.result.current.stale).toBe(false));
    expect(api.countOf('POST', CELL_URL)).toBe(2);
  });

  it('supports explicit pk / version and returns undefined when disabled', async () => {
    api.on('POST', CELL_URL, { value: 123 });
    const qc = createTestQueryClient();
    const hook = renderHook(({ enabled }: { enabled: boolean }) => useDbAdminCell({
      schema: 'public',
      table: 'orders',
      pk: { id: 3 },
      column: 'amount',
      version: 'v3',
      enabled,
    }), { wrapper: createWrapper(qc), initialProps: { enabled: false } });
    expect(hook.result.current.ready).toBe(false);
    expect(api.countOf('POST', CELL_URL)).toBe(0);

    hook.rerender({ enabled: true });
    await waitFor(() => expect(hook.result.current.value).toBe(123));
    expect(api.calls[0]?.body).toEqual({ pk: { id: 3 }, column: 'amount', version: 'v3' });
  });

  it('fetches cell imperatively with silent option', async () => {
    api.on('POST', CELL_URL, { value: null });
    const value = await fetchDbAdminCell({
      schema: 'public',
      table: 'orders',
      pk: { id: 1 },
      column: 'payload',
      version: 'v1',
    });
    expect(value).toBeNull();
    expect(api.calls[0]?.body).toEqual({ pk: { id: 1 }, column: 'payload', version: 'v1' });
  });
});
