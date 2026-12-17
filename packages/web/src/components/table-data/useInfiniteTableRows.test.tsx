import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useInfiniteTableRows } from './useInfiniteTableRows';

it('keeps the scroll window when a table tab is hidden and reopened', async () => {
  const fetchPage = vi.fn(async (page: number) => ({ list: [{ id: page }], total: 3 }));
  const { result, rerender } = renderHook(({ enabled }) => useInfiniteTableRows({
    enabled, identity: 'public.events', pageSize: 1, fetchPage, keepLoadedOnHide: true,
  }), { initialProps: { enabled: true } });
  await waitFor(() => expect(result.current.rows).toEqual([{ id: 1 }]));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.rows).toEqual([{ id: 1 }, { id: 2 }]));
  rerender({ enabled: false });
  rerender({ enabled: true });
  expect(fetchPage).toHaveBeenCalledTimes(2);
  expect(result.current.rows).toEqual([{ id: 1 }, { id: 2 }]);
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]));
});
