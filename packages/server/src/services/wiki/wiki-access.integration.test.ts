import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createPgClient } from '../../db/client';
import { withDbExecutor, wrapExecutorForTest } from '../../db';
import * as schema from '../../db/schema';

// 通知外投递显式隔断：夹具用户无真实地址的「数据巧合」不作保证，flush 在替身内直接成功返回
vi.mock('../messaging/notification-outbox.service', () => ({
  notify: vi.fn(async () => 1),
}));
import { runWithCurrentUser } from '../../lib/context';
import {
  createWikiDoc,
  deleteWikiDoc,
  getWikiDoc,
  getWikiDocVersion,
  listWikiDocs,
  moveWikiDoc,
  purgeWikiDoc,
  restoreWikiDoc,
  reviewWikiDoc,
  rollbackWikiDoc,
  submitWikiDoc,
  updateWikiDoc,
  getWikiDocTree,
} from './docs.service';
import { listMyWikiSpaces, saveWikiSpaceMembers } from './spaces.service';
import { createWikiComment, listWikiComments, updateWikiCommentStatus } from './comments.service';
import { getWikiStatsOverview } from './stats.service';

// 隔离库护栏：必须显式 WIKI_TEST_DATABASE_URL 且指向本机一次性审查库，杜绝误连运行时/生产库（testing.md 约定）
const testDatabaseUrl = process.env.WIKI_TEST_DATABASE_URL;
const client = testDatabaseUrl ? createPgClient(testDatabaseUrl, { max: 1, onnotice: () => undefined }) : null;
afterAll(() => client?.end());

interface Actor {
  userId: number;
  username: string;
  roles: string[];
  tenantId: null;
}

/**
 * 知识中心访问矩阵集成测试：真实 PostgreSQL + 事务回滚夹具（不落库、不依赖种子数据）。
 * 仅当 WIKI_TEST_DATABASE_URL 指向本机 zenith_wiki_review 时运行，缺省跳过并在报告中单独区分。
 */
describe.skipIf(!testDatabaseUrl)('wiki access matrix (PostgreSQL)', () => {
  it('enforces space/status/archive/version matrix and state-machine guards', async () => {
    const target = new URL(testDatabaseUrl!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.pathname !== '/zenith_wiki_review') {
      throw new Error('Requires disposable local zenith_wiki_review database (WIKI_TEST_DATABASE_URL)');
    }
    const testDb = drizzle(client!, { schema, casing: 'snake_case' });
    const rollback = new Error('rollback wiki fixtures');
    try {
      await testDb.transaction(async (tx) =>
        withDbExecutor(wrapExecutorForTest(tx), async () => {
          const suffix = randomUUID().slice(0, 8);
          const insertUser = async (label: string) => {
            const [user] = await tx
              .insert(schema.users)
              .values({
                username: `qa-wiki-${suffix}-${label}`,
                nickname: `QA${label}`,
                password: 'unused',
                userDataScope: 'all',
              })
              .returning();
            return user;
          };
          const ownerUser = await insertUser('owner');
          const editorUser = await insertUser('editor');
          const viewerUser = await insertUser('viewer');
          const outsiderUser = await insertUser('outsider');
          const actors: Record<string, Actor> = {
            owner: { userId: ownerUser.id, username: ownerUser.username, roles: [], tenantId: null },
            editor: { userId: editorUser.id, username: editorUser.username, roles: [], tenantId: null },
            viewer: { userId: viewerUser.id, username: viewerUser.username, roles: [], tenantId: null },
            outsider: { userId: outsiderUser.id, username: outsiderUser.username, roles: [], tenantId: null },
          };
          const as = <T>(actor: Actor, fn: () => Promise<T>) => runWithCurrentUser(actor, fn);

          const insertSpace = async (
            name: string,
            visibility: 'public' | 'private',
            status: 'enabled' | 'disabled',
          ) => {
            const [space] = await tx
              .insert(schema.wikiSpaces)
              .values({ name: `${name}-${suffix}`, visibility, status })
              .returning();
            return space;
          };
          const publicSpace = await insertSpace('QA公开空间', 'public', 'enabled');
          const privateSpace = await insertSpace('QA私有空间', 'private', 'enabled');
          const disabledSpace = await insertSpace('QA停用空间', 'public', 'disabled');
          const memberSpace = await insertSpace('QA成员空间', 'private', 'enabled');
          const addMember = (spaceId: number, userId: number, role: 'owner' | 'admin' | 'editor' | 'viewer') =>
            tx.insert(schema.wikiSpaceMembers).values({ spaceId, userId, role });
          await addMember(publicSpace.id, ownerUser.id, 'owner');
          await addMember(publicSpace.id, editorUser.id, 'editor');
          await addMember(publicSpace.id, viewerUser.id, 'viewer');
          await addMember(privateSpace.id, ownerUser.id, 'owner');
          await addMember(disabledSpace.id, ownerUser.id, 'owner');
          await addMember(disabledSpace.id, editorUser.id, 'editor');
          await addMember(memberSpace.id, ownerUser.id, 'owner');
          await addMember(memberSpace.id, editorUser.id, 'admin');

          const insertDoc = async (
            spaceId: number,
            createdBy: number,
            extra: Partial<typeof schema.wikiDocs.$inferInsert>,
          ) => {
            const [doc] = await tx
              .insert(schema.wikiDocs)
              .values({
                spaceId,
                title: `QA文档-${suffix}`,
                content: '# 正文',
                createdBy,
                updatedBy: createdBy,
                ...extra,
              })
              .returning();
            return doc;
          };
          const pubDoc = await insertDoc(publicSpace.id, editorUser.id, { status: 'published', currentVersion: 2 });
          await tx.insert(schema.wikiDocVersions).values([
            { docId: pubDoc.id, version: 1, title: pubDoc.title, content: 'SECRET-DRAFT', authorId: editorUser.id },
            { docId: pubDoc.id, version: 2, title: pubDoc.title, content: '# 已发布正文', authorId: editorUser.id },
          ]);
          await tx.insert(schema.wikiReviewRecords).values([
            { docId: pubDoc.id, version: 2, action: 'submit', actorId: editorUser.id },
            { docId: pubDoc.id, version: 2, action: 'approve', actorId: ownerUser.id },
          ]);
          const draftDoc = await insertDoc(publicSpace.id, editorUser.id, { status: 'draft' });
          const archDoc = await insertDoc(publicSpace.id, editorUser.id, { status: 'published', isArchived: true });
          const privDoc = await insertDoc(privateSpace.id, ownerUser.id, { status: 'published' });
          const disabledDoc = await insertDoc(disabledSpace.id, editorUser.id, { status: 'published' });
          const [privComment] = await tx
            .insert(schema.wikiComments)
            .values({
              docId: privDoc.id,
              content: '私有评论',
              authorId: ownerUser.id,
            })
            .returning();

          // ─── 可见性矩阵 ───
          await expect(as(actors.viewer, () => getWikiDoc(pubDoc.id))).resolves.toMatchObject({ status: 'published' });
          await expect(as(actors.viewer, () => getWikiDoc(draftDoc.id))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.outsider, () => getWikiDoc(privDoc.id))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.viewer, () => getWikiDoc(archDoc.id))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.editor, () => getWikiDocTree(disabledSpace.id))).rejects.toMatchObject({
            status: 403,
          });
          await expect(as(actors.editor, () => getWikiDoc(disabledDoc.id))).rejects.toMatchObject({ status: 403 });
          const disabledList = await as(actors.editor, () =>
            listWikiDocs({ page: 1, pageSize: 10, spaceId: disabledSpace.id }),
          );
          expect(disabledList.total).toBe(0);

          // ─── 版本白名单 ───
          await expect(as(actors.viewer, () => getWikiDocVersion(pubDoc.id, 1))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.viewer, () => getWikiDocVersion(pubDoc.id, 2))).resolves.toMatchObject({
            content: '# 已发布正文',
          });
          await expect(as(actors.editor, () => getWikiDocVersion(pubDoc.id, 1))).resolves.toMatchObject({
            content: 'SECRET-DRAFT',
          });

          // ─── 状态机：自审禁止 + 管理员通过 ───
          const pendingDoc = await as(actors.editor, () =>
            createWikiDoc({
              spaceId: publicSpace.id,
              title: `QA待审-${suffix}`,
              content: '# 待审',
              tagIds: [],
              fileIds: [],
              requireReadReceipt: false,
            }),
          );
          // wrapExecutorForTest 后审计代理与生产同路径注入 createdBy，作者口径断言保真（无需手工回填）
          await as(actors.editor, () => submitWikiDoc(pendingDoc.id));
          await expect(
            as(actors.editor, () => reviewWikiDoc(pendingDoc.id, { action: 'approve' })),
          ).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.editor, () => rollbackWikiDoc(pendingDoc.id, 1))).rejects.toMatchObject({
            status: 400,
          });
          await expect(as(actors.editor, () => moveWikiDoc(pendingDoc.id, { parentId: null }))).rejects.toMatchObject({
            status: 400,
          });
          await expect(
            as(actors.owner, () => reviewWikiDoc(pendingDoc.id, { action: 'approve' })),
          ).resolves.toMatchObject({ status: 'published' });

          // ─── 乐观锁：旧 revision 更新 409 ───
          const before = await as(actors.editor, () => getWikiDoc(draftDoc.id));
          await as(actors.editor, () =>
            updateWikiDoc(draftDoc.id, {
              title: before.title,
              content: '# 改过',
              revision: before.revision,
            }),
          );
          await expect(
            as(actors.editor, () =>
              updateWikiDoc(draftDoc.id, {
                title: before.title,
                content: '# 再次改',
                revision: before.revision,
              }),
            ),
          ).rejects.toMatchObject({ status: 409 });

          // ─── 回收站：purge 限管理员、restore 限作者/管理员 ───
          await as(actors.editor, () => deleteWikiDoc(draftDoc.id));
          await expect(as(actors.editor, () => purgeWikiDoc(draftDoc.id))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.viewer, () => restoreWikiDoc(draftDoc.id))).rejects.toMatchObject({ status: 403 });
          await expect(as(actors.editor, () => restoreWikiDoc(draftDoc.id))).resolves.toMatchObject({
            id: draftDoc.id,
          });

          // ─── 成员替换：夺权禁止 + 不存在/重复 400 ───
          await expect(
            as(actors.editor, () =>
              saveWikiSpaceMembers(memberSpace.id, {
                members: [{ userId: editorUser.id, role: 'owner' }],
              }),
            ),
          ).rejects.toMatchObject({ status: 403 });
          await expect(
            as(actors.editor, () =>
              saveWikiSpaceMembers(memberSpace.id, {
                members: [
                  { userId: ownerUser.id, role: 'owner' },
                  { userId: 999_999_999, role: 'viewer' },
                ],
              }),
            ),
          ).rejects.toMatchObject({ status: 400 });
          await expect(
            as(actors.editor, () =>
              saveWikiSpaceMembers(memberSpace.id, {
                members: [
                  { userId: ownerUser.id, role: 'owner' },
                  { userId: ownerUser.id, role: 'viewer' },
                ],
              }),
            ),
          ).rejects.toMatchObject({ status: 400 });

          // ─── 评论管理面：非成员不可见/不可审 ───
          const managed = await as(actors.editor, () => listWikiComments({ page: 1, pageSize: 50 }));
          expect(managed.list.map((c) => c.id)).not.toContain(privComment.id);
          await expect(
            as(actors.editor, () => updateWikiCommentStatus(privComment.id, 'hidden')),
          ).rejects.toMatchObject({ status: 403 });
          await expect(
            as(actors.owner, () => updateWikiCommentStatus(privComment.id, 'hidden')),
          ).resolves.toMatchObject({ status: 'hidden' });
          await expect(
            as(actors.viewer, () =>
              createWikiComment({
                docId: pubDoc.id,
                content: 'QA提及测试',
                mentionedUserIds: [999_999_999],
                isQuestion: false,
              }),
            ),
          ).rejects.toMatchObject({ status: 400 });

          // ─── 统计空间计数只计可达启用空间（与 spaces/my 口径一致，不含私有非成员/停用空间） ───
          const overview = await as(actors.outsider, () => getWikiStatsOverview());
          const mySpaces = await as(actors.outsider, () => listMyWikiSpaces());
          expect(overview.spaceCount).toBe(mySpaces.length);
          expect(mySpaces.map((s) => s.id)).not.toContain(privateSpace.id);
          expect(mySpaces.map((s) => s.id)).not.toContain(disabledSpace.id);
          // 绝对口径：独立 SQL 直查期望（启用且公开或成员），与服务实现交叉校验防共同偏移
          const [expectedRow] = await tx.execute(sql<{ count: number }>`
          select count(*)::int as count from wiki_spaces
          where status = 'enabled'
            and (visibility = 'public' or id in (select space_id from wiki_space_members where user_id = ${outsiderUser.id}))
        `);
          expect(overview.spaceCount).toBe(expectedRow.count);

          // 确认夹具行存在（防止静默回滚到空）
          const [check] = await tx
            .select({ id: schema.wikiDocs.id })
            .from(schema.wikiDocs)
            .where(eq(schema.wikiDocs.id, pubDoc.id));
          expect(check.id).toBe(pubDoc.id);
          throw rollback;
        }),
      );
    } catch (err) {
      if (err !== rollback) throw err;
    }
  }, 60_000);
});
