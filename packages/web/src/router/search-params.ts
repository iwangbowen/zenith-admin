import { globalSearchTypes, type GlobalSearchType } from '@zenith/shared/platform';

export interface AdminSearchSearch {
  q?: string;
  type?: GlobalSearchType;
  entityType?: string;
  entityKey?: string;
}

/** `/search` 的 typed search 校验：只保留已知字段，非法类型回退为空。 */
export function validateAdminSearchSearch(search: Record<string, unknown>): AdminSearchSearch {
  const type = typeof search.type === 'string' && (globalSearchTypes as readonly string[]).includes(search.type)
    ? search.type as GlobalSearchType
    : undefined;
  return {
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    type,
    entityType: typeof search.entityType === 'string' && search.entityType ? search.entityType : undefined,
    entityKey: typeof search.entityKey === 'string' && search.entityKey ? search.entityKey : undefined,
  };
}
