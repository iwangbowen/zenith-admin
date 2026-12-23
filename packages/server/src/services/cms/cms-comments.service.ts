import { buildListResult } from '../../lib/list-query';
import type { QueryOutputOf } from '@zenith/shared/core';
import { eq, asc, desc, and, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { cmsCommentContract, cmsCommentSchema } from '@zenith/shared/cms';
import { db } from '../../db';
import { cmsComments, cmsContents, cmsSites, members } from '../../db/schema';
import type { CmsSiteRow } from '../../db/schema';
import type { CmsCommentRow } from '../../db/schema';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { config } from '../../config';
import redis from '../../lib/redis';
import { invalidateCmsSiteCaches } from './cms-cache.service';
import { sanitizeUserText } from './cms-sensitive-words.service';
import { ensureCmsSubmitAllowed } from './cms-submit-guard';
import { assertSiteAccess, assertSitesAccess, ensureCmsSiteExists } from './cms-sites.service';
import { alias } from 'drizzle-orm/pg-core';
import { assertCompleteCmsBatch } from './cms-access';
import { assertChannelsAccess, getAccessibleChannelIds } from './cms-channels.service';
import { getEffectivelyEnabledCmsChannelIds } from './cms-channel-visibility.service';
import { resolveEffectiveCmsSite } from './cms-site-inheritance.service';
import { pickEntity } from '../../lib/entity-map';
import { enqueueCmsTelemetryConversion } from './cms-telemetry-business';

const SUBMIT_RL_PREFIX = `${config.redis.keyPrefix}cms:submit:`;
const SUBMIT_RL_WINDOW_SECONDS = 60;
const SUBMIT_RL_MAX = 5;

/** 前台提交限流：同 IP 每分钟最多 5 次（评论/表单共用） */
export async function throttleFrontSubmit(ip: string): Promise<void> {
  const key = `${SUBMIT_RL_PREFIX}${ip}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, SUBMIT_RL_WINDOW_SECONDS);
  if (count > SUBMIT_RL_MAX) {
    throw new HTTPException(429, { message: '提交过于频繁，请稍后再试' });
  }
}

// ─── 数据映射 ─────────────────────────────────────────────────────────────────
export function mapCmsComment(
  row: CmsCommentRow,
  extra?: { contentTitle?: string | null; parentNickname?: string | null; memberUsername?: string | null },
) {
  return pickEntity(cmsCommentSchema, row, {
    contentTitle: extra?.contentTitle ?? null,
    parentNickname: extra?.parentNickname ?? null,
    memberUsername: extra?.memberUsername ?? null,
  });
}

// ─── 前台提交 ─────────────────────────────────────────────────────────────────
export interface SubmitCommentInput {
  contentId: number;
  nickname: string;
  content: string;
  /** 回复的父评论 id（0/缺省 = 顶级评论） */
  parentId?: number;
  /** 登录会员提交时携带（昵称仍写入 nickname 快照） */
  memberId?: number | null;
  ip: string;
  userAgent: string | null;
  attribution?: unknown;
}

export async function getCmsCommentSite(contentId: number): Promise<CmsSiteRow | null> {
  const [row] = await db
    .select({ site: cmsSites })
    .from(cmsContents)
    .innerJoin(cmsSites, and(eq(cmsContents.siteId, cmsSites.id)))
    .where(eq(cmsContents.id, contentId))
    .limit(1);
  return row?.site ?? null;
}

/** 前台评论提交：限流 + 名单守卫 + 敏感词过滤 → 待审核；回复统一挂到顶级评论下（两级树） */
export async function submitCmsComment(input: SubmitCommentInput) {
  await throttleFrontSubmit(input.ip);
  const guard = await ensureCmsSubmitAllowed(
    [input.ip, input.memberId != null ? String(input.memberId) : null],
    `cms:comment:${input.contentId}`,
  );
  const [content] = await db
    .select({
      id: cmsContents.id,
      siteId: cmsContents.siteId,
      channelId: cmsContents.channelId,
      status: cmsContents.status,
      deletedAt: cmsContents.deletedAt,
      archivedAt: cmsContents.archivedAt,
      expireAt: cmsContents.expireAt,
    })
    .from(cmsContents)
    .where(eq(cmsContents.id, input.contentId))
    .limit(1);
  const effectiveSite = content ? await resolveEffectiveCmsSite(content.siteId).catch(() => null) : null;
  const effectiveChannels = content ? await getEffectivelyEnabledCmsChannelIds(content.siteId) : new Set<number>();
  if (
    !content ||
    content.status !== 'published' ||
    content.deletedAt ||
    content.archivedAt ||
    (content.expireAt && content.expireAt <= new Date()) ||
    !effectiveSite ||
    !effectiveSite.chain.every((site) => site.status === 'enabled') ||
    !effectiveChannels.has(content.channelId)
  ) {
    throw new HTTPException(404, { message: '内容不存在或未发布' });
  }
  let parentId = 0;
  if (input.parentId && input.parentId > 0) {
    const [parent] = await db
      .select({
        id: cmsComments.id,
        contentId: cmsComments.contentId,
        parentId: cmsComments.parentId,
        status: cmsComments.status,
      })
      .from(cmsComments)
      .where(and(eq(cmsComments.id, input.parentId)))
      .limit(1);
    if (!parent || parent.contentId !== input.contentId || parent.status !== 'approved') {
      throw new HTTPException(400, { message: '回复的评论不存在' });
    }
    // 两级树：回复"回复"时挂到其顶级评论下
    parentId = parent.parentId > 0 ? parent.parentId : parent.id;
  }
  const nickname = await sanitizeUserText(input.nickname.trim());
  const text = await sanitizeUserText(input.content.trim());
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(cmsComments)
      .values({
        siteId: content.siteId,
        contentId: input.contentId,
        parentId,
        memberId: input.memberId ?? null,
        nickname,
        content: text,
        status: 'pending',
        riskFlag: guard.watch ? 'watchlist' : null,
        ip: input.ip,
        userAgent: input.userAgent,
      })
      .returning();
    await enqueueCmsTelemetryConversion(
      tx,
      content.siteId,
      'comment',
      created.id,
      input.attribution,
      input.memberId,
      `content:${input.contentId}`,
    );
    return created;
  });
  return mapCmsComment(row);
}

/** 前台匿名点赞：同 IP 对同评论 24h 去重；返回最新点赞数（null = 评论不存在/重复点赞） */
export async function likeCmsComment(commentId: number, ip: string): Promise<number | null> {
  const dedupeKey = `${config.redis.keyPrefix}cms:comment-like:${commentId}:${ip}`;
  const first = await redis.set(dedupeKey, '1', 'EX', 86_400, 'NX').catch(() => 'OK');
  if (!first) return null;
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(cmsComments)
      .set({ likeCount: sql`${cmsComments.likeCount} + 1` })
      .where(and(eq(cmsComments.id, commentId), eq(cmsComments.status, 'approved')))
      .returning({ likeCount: cmsComments.likeCount, siteId: cmsComments.siteId, contentId: cmsComments.contentId });
    if (!row) return null;
    return row;
  });
  if (result) await invalidateCmsSiteCaches(result.siteId);
  return result?.likeCount ?? null;
}

/** 前台渲染：内容的已审核评论（旧→新） */
export async function listApprovedComments(contentId: number, limit = 100) {
  const rows = await db
    .select()
    .from(cmsComments)
    .where(and(eq(cmsComments.contentId, contentId), eq(cmsComments.status, 'approved')))
    .orderBy(asc(cmsComments.id))
    .limit(limit);
  return rows.map((r) => mapCmsComment(r));
}

// ─── 后台管理 ─────────────────────────────────────────────────────────────────
export async function listCmsComments(q: QueryOutputOf<typeof cmsCommentContract.list>) {
  await ensureCmsSiteExists(q.siteId);
  await assertSiteAccess(q.siteId);
  const accessibleChannelIds = await getAccessibleChannelIds();
  const contentIds =
    accessibleChannelIds === null
      ? undefined
      : db
          .select({ id: cmsContents.id })
          .from(cmsContents)
          .where(and(eq(cmsContents.siteId, q.siteId), inArray(cmsContents.channelId, accessibleChannelIds)));
  const where = buildWhere(
    eq(cmsComments.siteId, q.siteId),
    contentIds ? inArray(cmsComments.contentId, contentIds) : undefined,
    q.status ? eq(cmsComments.status, q.status) : undefined,
    q.source === 'member' ? isNotNull(cmsComments.memberId) : undefined,
    q.source === 'guest' ? isNull(cmsComments.memberId) : undefined,
  );
  // 注意：不能用 RQB `with: { content: ... }`——关系名与评论正文列 content 同名，会覆盖正文字段
  const parentComments = alias(cmsComments, 'parent_comments');
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(cmsComments, where),
    rows: () =>
      withPagination(
        db
          .select({
            comment: cmsComments,
            contentTitle: cmsContents.title,
            parentNickname: parentComments.nickname,
            memberUsername: members.username,
          })
          .from(cmsComments)
          .leftJoin(cmsContents, and(eq(cmsComments.contentId, cmsContents.id)))
          .leftJoin(parentComments, and(eq(cmsComments.parentId, parentComments.id)))
          .leftJoin(members, eq(cmsComments.memberId, members.id))
          .where(where)
          .orderBy(
            ...(q.sortBy
              ? [
                  sql`${q.sortOrder === 'asc' ? asc(cmsComments[q.sortBy]) : desc(cmsComments[q.sortBy])} nulls last`,
                  desc(cmsComments.id),
                ]
              : [desc(cmsComments.id)]),
          )
          .$dynamic(),
        q.page,
        q.pageSize,
      ),
    map: (r) =>
      mapCmsComment(r.comment, {
        contentTitle: r.contentTitle,
        parentNickname: r.parentNickname,
        memberUsername: r.memberUsername,
      }),
  });
}

/** 批量审核（通过/拒绝），返回受影响内容 id（供路由触发静态刷新） */
export async function auditCmsComments(ids: number[], status: 'approved' | 'rejected'): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await db.select().from(cmsComments).where(inArray(cmsComments.id, ids));
  assertCompleteCmsBatch(
    ids,
    rows.map((row) => row.id),
    '评论',
  );
  await assertSitesAccess(
    rows.map((row) => row.siteId),
    '无权管理该站点',
  );
  const contents = await db
    .select({ id: cmsContents.id, channelId: cmsContents.channelId })
    .from(cmsContents)
    .where(
      and(
        inArray(
          cmsContents.id,
          rows.map((row) => row.contentId),
        ),
      ),
    );
  await assertChannelsAccess(contents.map((content) => content.channelId));
  await db.transaction(async (tx) => {
    await tx.update(cmsComments).set({ status }).where(inArray(cmsComments.id, ids));
    await tx
      .update(cmsContents)
      .set({ updatedAt: new Date() })
      .where(
        inArray(
          cmsContents.id,
          contents.map((content) => content.id),
        ),
      );
  });
  return [...new Set(rows.map((r) => r.contentId))];
}

/** 批量删除，返回受影响内容 id */
export async function deleteCmsComments(ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await db.select().from(cmsComments).where(inArray(cmsComments.id, ids));
  assertCompleteCmsBatch(
    ids,
    rows.map((row) => row.id),
    '评论',
  );
  await assertSitesAccess(
    rows.map((row) => row.siteId),
    '无权管理该站点',
  );
  const contents = await db
    .select({ channelId: cmsContents.channelId })
    .from(cmsContents)
    .where(
      inArray(
        cmsContents.id,
        rows.map((row) => row.contentId),
      ),
    );
  await assertChannelsAccess(contents.map((content) => content.channelId));
  await db.transaction(async (tx) => {
    await tx.delete(cmsComments).where(inArray(cmsComments.id, ids));
    await tx
      .update(cmsContents)
      .set({ updatedAt: new Date() })
      .where(
        inArray(
          cmsContents.id,
          rows.map((row) => row.contentId),
        ),
      );
  });
  return [...new Set(rows.filter((r) => r.status === 'approved').map((r) => r.contentId))];
}

/** 待审核评论数（角标） */
export async function countPendingComments(siteId: number): Promise<number> {
  await ensureCmsSiteExists(siteId);
  await assertSiteAccess(siteId);
  const accessibleChannelIds = await getAccessibleChannelIds();
  const contentIds =
    accessibleChannelIds === null
      ? undefined
      : db
          .select({ id: cmsContents.id })
          .from(cmsContents)
          .where(and(eq(cmsContents.siteId, siteId), inArray(cmsContents.channelId, accessibleChannelIds)));
  return db.$count(
    cmsComments,
    buildWhere(
      eq(cmsComments.siteId, siteId),
      eq(cmsComments.status, 'pending'),
      contentIds ? inArray(cmsComments.contentId, contentIds) : undefined,
    ),
  );
}
