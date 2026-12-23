// oxlint-disable-next-line no-restricted-imports -- 治理批量结果计数只在响应信封 message 里，经 apiRaw 手写回传（同 rules 域 H5 保留模式）；失效仍按 contractKey 精确前缀
import { keepPreviousData, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  wikiGovernanceContract,
  type WikiGovernanceArchiveInput,
  type WikiGovernanceBatchInput,
  type WikiGovernanceKind,
  type WikiGovernanceOwnerInput,
  type WikiGovernanceReviewInput,
} from '@zenith/shared/wiki';
import { apiRaw, useApiMutation, useApiQuery } from '@/lib/contract-query';
import { unwrap } from '@/lib/query';
import {
  wikiDocDetailPrefix,
  wikiDocFavoriteKeys,
  wikiDocKeys,
  wikiDocRecentKey,
  wikiDocSearchKey,
  wikiDocTreeKeys,
} from './wiki-docs';
import { wikiGovernanceKeys, wikiStatsKeys, type WikiGovernanceDocListParams } from './wiki-query-keys';

export { wikiGovernanceKeys, type WikiGovernanceDocListParams } from './wiki-query-keys';

export function useWikiGovernanceDocs(kind: WikiGovernanceKind, params: WikiGovernanceDocListParams, enabled = true) {
  return useApiQuery(
    wikiGovernanceContract.listDocs,
    { query: { ...params, kind } },
    { placeholderData: keepPreviousData, enabled },
  );
}

export function useWikiNoResultKeywords(enabled = true) {
  return useApiQuery(wikiGovernanceContract.noResultKeywords, { enabled });
}

/** 治理批量操作共用失效：各清单相互流动（归档会离开原清单进入已归档等） */
function invalidateGovernance(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: wikiGovernanceKeys.lists });
}

/** 提醒是纯通知副作用，不改变任何列表数据，无需失效；回传后端计数文案（去重后实际提醒人数） */
export function useRemindGovernanceOwners() {
  return useMutation({
    mutationFn: async (body: WikiGovernanceBatchInput) => {
      const res = await apiRaw(wikiGovernanceContract.remind, { body });
      unwrap(res);
      return res.message;
    },
  });
}

/** 归档影响治理清单、文档列表与目录树（归档后从树 / 列表 / 收藏 / 搜索隐藏），详情同步失效；回传后端实际处理数文案 */
export function useArchiveGovernanceDocs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: WikiGovernanceArchiveInput) => {
      const res = await apiRaw(wikiGovernanceContract.archive, { body });
      unwrap(res);
      return res.message;
    },
    onSuccess: () => {
      invalidateGovernance(qc);
      void qc.invalidateQueries({ queryKey: wikiDocKeys.lists });
      void qc.invalidateQueries({ queryKey: wikiDocTreeKeys.all });
      void qc.invalidateQueries({ queryKey: wikiDocDetailPrefix });
      void qc.invalidateQueries({ queryKey: wikiDocFavoriteKeys.all });
      void qc.invalidateQueries({ queryKey: wikiDocSearchKey });
      void qc.invalidateQueries({ queryKey: wikiDocRecentKey });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.ops });
    },
  });
}

export function useSetGovernanceOwner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: WikiGovernanceOwnerInput) => {
      const res = await apiRaw(wikiGovernanceContract.setOwner, { body });
      unwrap(res);
      return res.message;
    },
    onSuccess: () => {
      invalidateGovernance(qc);
      void qc.invalidateQueries({ queryKey: wikiDocDetailPrefix });
      void qc.invalidateQueries({ queryKey: wikiDocSearchKey });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.ops });
    },
  });
}

export function useSetGovernanceReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: WikiGovernanceReviewInput) => {
      const res = await apiRaw(wikiGovernanceContract.setReviewCycle, { body });
      unwrap(res);
      return res.message;
    },
    onSuccess: () => {
      invalidateGovernance(qc);
      void qc.invalidateQueries({ queryKey: wikiDocDetailPrefix });
      void qc.invalidateQueries({ queryKey: wikiDocSearchKey });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.ops });
    },
  });
}

/** 导入生成新草稿：文档列表与对应空间目录树刷新 */
export function useImportWikiDocs() {
  return useApiMutation(wikiGovernanceContract.importDocs, {
    invalidate: (qc, _output, { body }) => {
      void qc.invalidateQueries({ queryKey: wikiDocKeys.lists });
      void qc.invalidateQueries({ queryKey: wikiDocTreeKeys.of(body.spaceId) });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.overview });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.contributors });
      void qc.invalidateQueries({ queryKey: wikiStatsKeys.ops });
    },
  });
}
