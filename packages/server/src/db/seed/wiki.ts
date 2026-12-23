import {
  wikiSpaces,
  wikiSpaceMembers,
  wikiTags,
  wikiTemplates,
  wikiDocs,
  wikiDocVersions,
  wikiDocTags,
  wikiComments,
  wikiSearchLogs,
} from '../schema';
import { eq, sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import {
  SEED_WIKI_SPACES,
  SEED_WIKI_SPACE_MEMBERS,
  SEED_WIKI_TAGS,
  SEED_WIKI_TEMPLATES,
  SEED_WIKI_DOCS,
  SEED_WIKI_COMMENTS,
  SEED_WIKI_SEARCH_LOGS,
} from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedWiki(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 知识中心（Wiki）────────────────────────────────────────────────────────
  await db
    .insert(wikiSpaces)
    .overridingSystemValue()
    .values(
      SEED_WIKI_SPACES.map(({ id, name, description, icon, visibility, status, sort, aiSyncEnabled }) => ({
        id,
        name,
        description,
        icon,
        visibility,
        status,
        sort,
        aiSyncEnabled,
      })),
    )
    .onConflictDoNothing({ target: wikiSpaces.id });
  await db.execute(sql`SELECT setval('wiki_spaces_id_seq', GREATEST((SELECT MAX(id) FROM wiki_spaces), 1))`);

  await db.insert(wikiSpaceMembers).values(SEED_WIKI_SPACE_MEMBERS).onConflictDoNothing();

  await db
    .insert(wikiTags)
    .overridingSystemValue()
    .values(SEED_WIKI_TAGS.map(({ id, name, color }) => ({ id, name, color })))
    .onConflictDoNothing({ target: wikiTags.id });
  await db.execute(sql`SELECT setval('wiki_tags_id_seq', GREATEST((SELECT MAX(id) FROM wiki_tags), 1))`);

  await db
    .insert(wikiTemplates)
    .overridingSystemValue()
    .values(
      SEED_WIKI_TEMPLATES.map(({ id, name, description, content, status, sort }) => ({
        id,
        name,
        description,
        content,
        status,
        sort,
      })),
    )
    .onConflictDoNothing({ target: wikiTemplates.id });
  await db.execute(sql`SELECT setval('wiki_templates_id_seq', GREATEST((SELECT MAX(id) FROM wiki_templates), 1))`);

  await db
    .insert(wikiDocs)
    .overridingSystemValue()
    .values(
      SEED_WIKI_DOCS.map(
        ({
          id,
          spaceId,
          parentId,
          title,
          summary,
          content,
          status,
          sort,
          isPinned,
          ownerId,
          expireAt,
          reviewCycleDays,
          nextReviewAt,
          isArchived,
          updatedDaysAgo,
        }) => ({
          id,
          spaceId,
          parentId,
          title,
          summary,
          content,
          status,
          sort,
          isPinned,
          ownerId: ownerId ?? null,
          expireAt: expireAt ? new Date(expireAt) : null,
          reviewCycleDays: reviewCycleDays ?? null,
          nextReviewAt: nextReviewAt ? new Date(nextReviewAt) : null,
          isArchived: isArchived ?? false,
          publishedAt: status === 'published' ? new Date() : null,
          updatedAt: updatedDaysAgo ? new Date(Date.now() - updatedDaysAgo * 24 * 60 * 60 * 1000) : new Date(),
        }),
      ),
    )
    .onConflictDoNothing({ target: wikiDocs.id });
  await db.execute(sql`SELECT setval('wiki_docs_id_seq', GREATEST((SELECT MAX(id) FROM wiki_docs), 1))`);

  // v1 版本快照（unique(docId, version) 保证幂等）
  await db
    .insert(wikiDocVersions)
    .values(
      SEED_WIKI_DOCS.map(({ id, title, content }) => ({
        docId: id,
        version: 1,
        title,
        content,
        changeNote: '创建文档',
        authorId: 1,
      })),
    )
    .onConflictDoNothing();

  await db
    .insert(wikiDocTags)
    .values(SEED_WIKI_DOCS.flatMap(({ id, tagIds }) => tagIds.map((tagId) => ({ docId: id, tagId }))))
    .onConflictDoNothing();

  await db
    .insert(wikiComments)
    .overridingSystemValue()
    .values(
      SEED_WIKI_COMMENTS.map(({ id, docId, parentId, content, status, authorId }) => ({
        id,
        docId,
        parentId,
        content,
        status,
        authorId,
      })),
    )
    .onConflictDoNothing({ target: wikiComments.id });
  await db.execute(sql`SELECT setval('wiki_comments_id_seq', GREATEST((SELECT MAX(id) FROM wiki_comments), 1))`);

  // 无结果搜索词演示数据：按关键词去重写入，重复执行不堆积
  for (const log of SEED_WIKI_SEARCH_LOGS) {
    const hit = await db.$count(wikiSearchLogs, eq(wikiSearchLogs.keyword, log.keyword));
    if (hit === 0) {
      await db
        .insert(wikiSearchLogs)
        .values({ keyword: log.keyword, resultCount: log.resultCount, userId: log.userId });
    }
  }

  logger.info('  ✔ Wiki seeded (onConflictDoNothing)');
}
