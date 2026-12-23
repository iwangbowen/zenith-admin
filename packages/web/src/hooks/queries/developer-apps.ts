/* oxlint-disable-next-line no-restricted-imports -- useMyAppListAll 需组合分页请求拉满全量应用，useApiQuery 无法表达多页聚合；queryKey 仍由 contractKey 生成 */
import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query';
import { resourceKeyOf, type BodyOf, type QueryOf } from '@zenith/shared/core';
import { developerAppContract } from '@zenith/shared/open-platform';
import type { OAuth2Client } from '@zenith/shared/open-platform';
import { LOOKUP_STALE_TIME } from '@/lib/query';
import { api, useSaveMutation, contractKey, useApiMutation, useApiQuery } from '@/lib/contract-query';
import { oauth2AppKeys } from './oauth2-apps';

export type MyAppListParams = QueryOf<typeof developerAppContract.list>;

/** 新增与编辑共用同一表单：必填字段由表单 rules 保证，服务端 schema 兜底校验 */
export type SaveMyAppValues = BodyOf<typeof developerAppContract.update>;

export type DebugMyAppValues = BodyOf<typeof developerAppContract.debug>;

const DEVELOPER_APP_KEY = resourceKeyOf(developerAppContract.basePath);

export const developerAppKeys = {
  all: [DEVELOPER_APP_KEY] as const,
  lists: contractKey(developerAppContract.list),
  list: (params: MyAppListParams) => contractKey(developerAppContract.list, { query: params }),
  detail: (id: number) => contractKey(developerAppContract.detail, { params: { id } }),
  quota: (id: number) => contractKey(developerAppContract.quotaUsage, { params: { id } }),
  debugEndpoints: contractKey(developerAppContract.debugEndpoints),
};

/**
 * 应用写操作（创建 / 更新 / 删除 / 提交审核 / 轮换密钥）改变列表、详情与配额用量，
 * 端点目录是低频字典型数据、与应用无关，所以失效列表与按 id 的查询而非整个资源根。
 */
function invalidateMyApps(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: developerAppKeys.lists });
  void qc.invalidateQueries({ queryKey: contractKey(developerAppContract.detail) });
  void qc.invalidateQueries({ queryKey: contractKey(developerAppContract.quotaUsage) });
  // 同一应用在管理端双根缓存（列表/详情/下拉选项），开发者侧写操作后一并失效
  void qc.invalidateQueries({ queryKey: oauth2AppKeys.all });
}

/** 可调试的开放 API 端点目录（由服务端按实际路由派生，属低频字典型数据） */
export function useDebugEndpoints() {
  return useApiQuery(developerAppContract.debugEndpoints, {
    staleTime: LOOKUP_STALE_TIME,
    requestOptions: { silent: true },
  });
}

export function useMyAppList(params: MyAppListParams) {
  return useApiQuery(developerAppContract.list, { query: params }, { placeholderData: keepPreviousData });
}

/** 调试台应用选择需要全量自有应用：按 total 拉满全部分页（安全兜底 200 页=2 万个），避免 pageSize 硬截断静默丢应用 */
export function useMyAppListAll() {
  return useQuery({
    queryKey: [...developerAppKeys.lists, 'all-apps'] as const,
    staleTime: LOOKUP_STALE_TIME,
    queryFn: async () => {
      const pageSize = 100;
      const all: OAuth2Client[] = [];
      for (let page = 1; page <= 200; page += 1) {
        const result = await api(developerAppContract.list, { query: { page, pageSize } });
        all.push(...result.list);
        if (all.length >= result.total || result.list.length < pageSize) break;
      }
      return all;
    },
  });
}

export function useMyAppDetail(id: number | undefined, enabled = true) {
  return useApiQuery(
    developerAppContract.detail,
    { params: { id: id ?? 0 } },
    { enabled: enabled && id !== undefined },
  );
}

/** 无 id 走创建（POST，返回含一次性 clientSecret），有 id 走更新（PUT） */
export function useSaveMyApp() {
  return useSaveMutation(developerAppContract.create, developerAppContract.update, {
    invalidate: (qc) => invalidateMyApps(qc),
  });
}

export function useDeleteMyApp() {
  return useApiMutation(developerAppContract.remove, { invalidate: invalidateMyApps });
}

export function useSubmitMyApp() {
  return useApiMutation(developerAppContract.submit, { invalidate: invalidateMyApps });
}

export function useRotateMyAppSecret() {
  return useApiMutation(developerAppContract.regenerateSecret, { invalidate: invalidateMyApps });
}

export function useMyAppQuota(id: number | undefined, enabled = true) {
  return useApiQuery(
    developerAppContract.quotaUsage,
    { params: { id: id ?? 0 } },
    {
      enabled: enabled && id !== undefined,
      refetchInterval: 10_000,
    },
  );
}

/** 在线调试只读取网关响应，不改变任何缓存 */
export function useDebugMyApp() {
  return useApiMutation(developerAppContract.debug);
}
