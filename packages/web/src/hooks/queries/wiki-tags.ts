import type { QueryClient } from '@tanstack/react-query';
import type { QueryOf } from '@zenith/shared/core';
import { wikiTagContract } from '@zenith/shared/wiki';
import { createResourceQueries } from '@/lib/contract-query';
import { wikiDocDetailPrefix, wikiDocKeys, wikiDocSearchKey } from './wiki-docs';

export type WikiTagListParams = NonNullable<QueryOf<typeof wikiTagContract.list>>;

/** 标签增删改会改变文档详情/列表/搜索结果中的标签展示，文档侧一并失效 */
function invalidateDocsWithTags(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: wikiDocKeys.lists });
  void qc.invalidateQueries({ queryKey: wikiDocDetailPrefix });
  void qc.invalidateQueries({ queryKey: wikiDocSearchKey });
}

/** 标签没有详情端点：契约未声明 detail，工厂不提供 useDetail */
export const {
  keys: wikiTagKeys,
  useList: useWikiTagList,
  useSave: useSaveWikiTag,
  useDelete: useDeleteWikiTags,
  useLookup: useAllWikiTags,
} = createResourceQueries(wikiTagContract, {
  onSaved: invalidateDocsWithTags,
  onDeleted: invalidateDocsWithTags,
});
