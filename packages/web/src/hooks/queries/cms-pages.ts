import { invalidateCmsPagePresetUsages } from './cms-page-presets';
import { invalidateCmsPublishingViews } from './cms-stage3';
import { keepPreviousData } from '@tanstack/react-query';
import type { QueryOf } from '@zenith/shared/core';
import { cmsPageContract } from '@zenith/shared/cms';
import { contractKey, createResourceQueries, useApiMutation, useApiQuery } from '@/lib/contract-query';

export type CmsPageListParams = NonNullable<QueryOf<typeof cmsPageContract.list>>;

const resource = createResourceQueries(cmsPageContract, {
  onSaved: (qc) => {
    invalidateCmsPagePresetUsages(qc);
    invalidateCmsPublishingViews(qc);
    void qc.invalidateQueries({ queryKey: contractKey(cmsPageContract.quality) });
  },
  onDeleted: (qc) => {
    invalidateCmsPagePresetUsages(qc);
    invalidateCmsPublishingViews(qc);
  },
});

export const cmsPageKeys = {
  ...resource.keys,
  acls: (id: number | undefined) => contractKey(cmsPageContract.blockAcls, { params: { id: id ?? 0 }, query: {} }),
};

export function useCmsPageList(params: Omit<CmsPageListParams, 'siteId'> & { siteId: number | undefined }) {
  return useApiQuery(
    cmsPageContract.list,
    { query: { ...params, siteId: params.siteId ?? 0 } },
    {
      enabled: !!params.siteId,
      placeholderData: keepPreviousData,
    },
  );
}

export function useCmsPageDetail(id: number | undefined) {
  return resource.useDetail(id, !!id);
}

export const useSaveCmsPage = resource.useSave;
export const useDeleteCmsPages = resource.useDelete;

export function useCmsPageBlockAcls(id: number | undefined, enabled = true) {
  return useApiQuery(
    cmsPageContract.blockAcls,
    { params: { id: id ?? 0 }, query: {} },
    {
      enabled: enabled && !!id,
    },
  );
}

/** 区块 ACL 决定详情里各区块的 canManage / aclConfigured 标记 */
export function useSetCmsPageBlockAcls() {
  return useApiMutation(cmsPageContract.setBlockAcls, {
    invalidate: (qc, _output, { params }) => {
      void qc.invalidateQueries({ queryKey: cmsPageKeys.detail(params.id) });
      void qc.invalidateQueries({ queryKey: cmsPageKeys.acls(params.id) });
    },
  });
}
export const useCmsPageQuality = (id?: number, enabled = true) =>
  useApiQuery(cmsPageContract.quality, { params: { id: id ?? 0 } }, { enabled: !!id && enabled });
