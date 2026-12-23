import { getTableColumns, sql } from 'drizzle-orm';
import { wikiDocs, type WikiDocRow } from '../../db/schema';

/** Metadata-only read paths must not fetch or decode the Markdown body. */
const { content: _content, ...columns } = getTableColumns(wikiDocs);
export const wikiDocListColumns = {
  ...columns,
  // 最近一次提交审核的人（撤回权限与禁自审的前端判定单一真相，列表子查询一次带出）
  lastSubmitActorId: sql<
    number | null
  >`(select actor_id from wiki_review_records where doc_id = wiki_docs.id and action = 'submit' order by id desc limit 1)`,
};
export type WikiDocListRow = Omit<WikiDocRow, 'content'> & { lastSubmitActorId?: number | null };
