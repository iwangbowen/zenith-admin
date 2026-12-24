import { aiPromptTemplateContract } from '@zenith/shared/ai';
import type { QueryOf } from '@zenith/shared/core';
import { api, contractKey, createResourceQueries, useSaveMutation } from '@/lib/contract-query';

export type AiPromptListParams = NonNullable<QueryOf<typeof aiPromptTemplateContract.list>>;

const promptResources = createResourceQueries(aiPromptTemplateContract);

/** 可用模板列表（对话角色选择器用）由模板集合派生，保存 / 删除后随 lookup 一并失效 */
export const {
  keys: aiPromptKeys,
  useList: useAiPromptList,
  useDetail: useAiPromptDetail,
  useDelete: useDeleteAiPrompts,
  useLookup: useAvailableAiPrompts,
} = promptResources;

/** 保存模板会同时产生历史版本快照，除模板本身外还需失效版本列表，避免再次打开版本抽屉读到旧缓存 */
export function useSaveAiPrompt() {
  return useSaveMutation(aiPromptTemplateContract.create, aiPromptTemplateContract.update, {
    invalidate: (qc, saved) => {
      void qc.invalidateQueries({ queryKey: aiPromptKeys.detail(saved.id) });
      void qc.invalidateQueries({ queryKey: aiPromptKeys.lists });
      void qc.invalidateQueries({ queryKey: aiPromptKeys.lookup });
      void qc.invalidateQueries({
        queryKey: contractKey(aiPromptTemplateContract.versions, { params: { id: saved.id } }),
      });
    },
  });
}

/** 记录模板被应用为对话角色一次（使用统计，fire-and-forget 场景静默失败） */
export function recordAiPromptUse(id: number) {
  return api(aiPromptTemplateContract.use, { params: { id } }, { silent: true }).catch(() => {});
}
