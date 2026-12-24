import { ASYNC_TASK_STATUSES, type AsyncTask, type AsyncTaskStatus } from '@zenith/shared/tasks';
import { enumValueOf } from '@zenith/shared/core';
import { useAsyncTaskDetail } from '@/hooks/queries/async-tasks';
import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';
import { useListUrl } from '@/hooks/useListUrl';

export const TASK_ITEMS_URL_KEY = 'items';

function readTaskFilters(params: Record<string, string>) {
  const keyword = params.keyword?.trim() ?? '';
  const status = enumValueOf(ASYNC_TASK_STATUSES, params.status);
  const taskType = params.taskType?.trim() || undefined;
  return keyword || status || taskType ? { keyword, status, taskType } : undefined;
}

export function useTaskCenterEntry(
  activeTab: string,
  applyFilters: (filters: { keyword: string; status?: AsyncTaskStatus; taskType?: string }) => void,
) {
  const [target, setTarget] = useTabScopedSelection<{ id: number; record?: AsyncTask }>(activeTab, 'tasks');
  const itemList = useListUrl(TASK_ITEMS_URL_KEY);
  const query = useAsyncTaskDetail(target?.id);
  useListDeepLink(
    ['keyword', 'status', 'taskType', 'taskId'],
    (params) => {
      const filters = readTaskFilters(params);
      if (filters) applyFilters(filters);
      const id = parseListDeepLinkId(params.taskId);
      if (id !== undefined) {
        if (target && target.id !== id) itemList.update({ page: null }, true);
        setTarget({ id });
      }
    },
    {
      getNextParams: (params) =>
        readTaskFilters(params) || parseListDeepLinkId(params.taskId) ? { tab: 'tasks' } : undefined,
    },
  );
  return {
    detailId: target?.id,
    detailTask: query.isError ? undefined : (query.data ?? target?.record),
    detailError: query.isError,
    openTask: (record: AsyncTask) => {
      itemList.update({ page: null }, true);
      setTarget({ id: record.id, record });
    },
    closeTask: () => {
      itemList.update({ page: null }, true);
      setTarget(undefined);
    },
  };
}
