import { and, desc, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { RE2JS } from 're2js';
import {
  mpAutoReplyContract,
  mpAutoReplySchema,
  mpUnmatchedKeywordSchema,
  type MpReplyArticle,
  type MpReplyContentType,
} from '@zenith/shared/mp';
import { db } from '../../db';
import { mpAutoReplies, mpUnmatchedKeywords, type MpAutoReplyRow, type MpUnmatchedKeywordRow } from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { defineCrudService } from '../../lib/crud-service';
import { formatDateTime } from '../../lib/datetime';
import { entityMapper } from '../../lib/entity-map';
import { listRows } from '../../lib/list-query';
import { tenantScope } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { ensureMpAccountExists } from './mp-account.service';

export const mapMpAutoReply = entityMapper(mpAutoReplySchema, (row: MpAutoReplyRow) => ({
  newsArticles: row.newsArticles ?? null,
}));

const mpAutoReplyCrud = defineCrudService(mpAutoReplyContract, {
  table: mpAutoReplies,
  map: mapMpAutoReply,
  notFound: '自动回复不存在',
  tenant: true,
  list: (q) => ({
    where: [
      eq(mpAutoReplies.accountId, q.accountId),
      q.replyType ? eq(mpAutoReplies.replyType, q.replyType) : undefined,
      keywordCondition(q.keyword, [mpAutoReplies.keyword], 'ilike'),
    ],
    orderBy: [mpAutoReplies.replyType, mpAutoReplies.sort, mpAutoReplies.id],
  }),
  create: {
    before: async (data) => {
      await ensureMpAccountExists(data.accountId);
      assertAutoReplyContentRules(data);
      // 关注回复 / 默认回复 每账号仅允许一条
      if (data.replyType === 'subscribe' || data.replyType === 'default') {
        const [existing] = await db
          .select({ id: mpAutoReplies.id })
          .from(mpAutoReplies)
          .where(
            and(
              eq(mpAutoReplies.accountId, data.accountId),
              eq(mpAutoReplies.replyType, data.replyType),
              tenantScope(mpAutoReplies),
            ),
          )
          .limit(1);
        if (existing) {
          throw new HTTPException(400, {
            message: data.replyType === 'subscribe' ? '已存在关注回复，请直接编辑' : '已存在默认回复，请直接编辑',
          });
        }
      }
    },
  },
});

export async function listMpAutoReplies(q: Parameters<typeof mpAutoReplyCrud.list>[0]) {
  await ensureMpAccountExists(q.accountId);
  return mpAutoReplyCrud.list(q);
}

export const {
  ensure: ensureMpAutoReplyExists,
  create: createMpAutoReply,
  remove: deleteMpAutoReply,
} = mpAutoReplyCrud;

export const getMpAutoReplyBeforeAudit = mpAutoReplyCrud.get;

/**
 * 自动回复内容组合规则（创建/更新合并后共用）：
 * 关键词回复必须有关键词；文本须有内容；图片/语音/视频须有素材；图文须有文章；regex 须可编译（RE2 语义，天然防 ReDoS）。
 */
export function assertAutoReplyContentRules(d: {
  replyType?: string;
  keyword?: string | null;
  matchType?: string;
  contentType?: string;
  content?: string | null;
  mediaId?: string | null;
  newsArticles?: unknown[] | null;
}): void {
  if (d.replyType === 'keyword' && !d.keyword) throw new HTTPException(400, { message: '关键词回复必须填写关键词' });
  if (d.contentType === 'text' && !d.content) throw new HTTPException(400, { message: '请填写回复内容' });
  if (d.contentType && ['image', 'voice', 'video'].includes(d.contentType) && !d.mediaId)
    throw new HTTPException(400, { message: '请选择素材' });
  if (d.contentType === 'news' && !(d.newsArticles && d.newsArticles.length > 0))
    throw new HTTPException(400, { message: '请至少添加一篇图文' });
  if (d.matchType === 'regex' && d.keyword) {
    try {
      RE2JS.compile(d.keyword);
    } catch {
      throw new HTTPException(400, { message: '正则表达式不合法' });
    }
  }
}

export async function updateMpAutoReply(id: number, data: Parameters<typeof mpAutoReplyCrud.update>[1]) {
  const existing = await ensureMpAutoReplyExists(id);
  // 空补丁直接返回，避免 Drizzle "No values to set"
  if (Object.keys(data).length === 0) return mapMpAutoReply(existing);
  // 合并现有行后再校验组合规则，防止部分更新写出创建期禁止的非法状态
  assertAutoReplyContentRules({
    replyType: existing.replyType,
    keyword: data.keyword ?? existing.keyword,
    matchType: data.matchType ?? existing.matchType,
    contentType: data.contentType ?? existing.contentType,
    content: data.content ?? existing.content,
    mediaId: data.mediaId ?? existing.mediaId,
    newsArticles: (data.newsArticles ?? existing.newsArticles) as unknown[] | null,
  });
  return mpAutoReplyCrud.update(id, data);
}

export const mpAutoReplyService = {
  ...mpAutoReplyCrud,
  list: listMpAutoReplies,
  update: updateMpAutoReply,
};

export const mapMpUnmatchedKeyword = entityMapper(mpUnmatchedKeywordSchema, (row: MpUnmatchedKeywordRow) => ({
  lastAt: formatDateTime(row.lastAt),
}));

export async function getMpUnmatchedKeywordBeforeAudit(id: number) {
  const [row] = await db
    .select()
    .from(mpUnmatchedKeywords)
    .where(and(eq(mpUnmatchedKeywords.id, id), tenantScope(mpUnmatchedKeywords)))
    .limit(1);
  if (!row) return null;
  return mapMpUnmatchedKeyword(row);
}

/** 回调匹配到的回复（含富媒体字段） */
export interface ResolvedReply {
  contentType: MpReplyContentType;
  content: string | null;
  mediaId: string | null;
  newsArticles: MpReplyArticle[] | null;
  transferToKf: boolean;
}

function toResolved(row: MpAutoReplyRow): ResolvedReply {
  return {
    contentType: row.contentType,
    content: row.content ?? null,
    mediaId: row.mediaId ?? null,
    newsArticles: row.newsArticles ?? null,
    transferToKf: row.transferToKf,
  };
}

function keywordMatches(text: string, keyword: string, matchType: string): boolean {
  if (matchType === 'exact') return text === keyword;
  if (matchType === 'regex') {
    // RE2 线性时间匹配：语法合法的回溯型模式（如 (a+)+$）在 RE2 下不会卡死事件循环
    try {
      return RE2JS.compile(keyword).test(text);
    } catch {
      return false;
    }
  }
  return text.includes(keyword);
}

/** 记录未命中关键词（按 account+keyword 累计），仅对疑似关键词（短文本）记录，便于优化关键词库。 */
async function logUnmatchedKeyword(accountId: number, tenantId: number | null, text: string): Promise<void> {
  const kw = text.trim().slice(0, 128);
  if (!kw || kw.length > 20) return;
  await db
    .insert(mpUnmatchedKeywords)
    .values({ accountId, keyword: kw, count: 1, lastAt: new Date(), tenantId })
    .onConflictDoUpdate({
      target: [mpUnmatchedKeywords.accountId, mpUnmatchedKeywords.keyword],
      set: { count: sql`${mpUnmatchedKeywords.count} + 1`, lastAt: new Date() },
    });
}

/**
 * 回调匹配自动回复（无登录上下文，按 accountId 过滤）。
 * - 关注事件 → 关注回复
 * - 文本消息 → 关键词回复（按 sort，exact/contain/regex），未命中则记录热词并回默认回复
 * 返回结构化回复（含富媒体 + 是否转人工），无匹配返回 null。
 */
export async function resolveAutoReply(
  accountId: number,
  input: { event?: string; text?: string },
  tenantId: number | null = null,
  opts?: { recordUnmatched?: boolean },
): Promise<ResolvedReply | null> {
  if (input.event === 'subscribe') {
    const [r] = await db
      .select()
      .from(mpAutoReplies)
      .where(
        and(
          eq(mpAutoReplies.accountId, accountId),
          eq(mpAutoReplies.replyType, 'subscribe'),
          eq(mpAutoReplies.status, 'enabled'),
        ),
      )
      .limit(1);
    return r ? toResolved(r) : null;
  }
  if (input.text != null) {
    const keywordReplies = await db
      .select()
      .from(mpAutoReplies)
      .where(
        and(
          eq(mpAutoReplies.accountId, accountId),
          eq(mpAutoReplies.replyType, 'keyword'),
          eq(mpAutoReplies.status, 'enabled'),
        ),
      )
      .orderBy(mpAutoReplies.sort, mpAutoReplies.id);
    for (const r of keywordReplies) {
      if (!r.keyword) continue;
      if (keywordMatches(input.text, r.keyword, r.matchType)) return toResolved(r);
    }
    // 未命中关键词：记录热词（最佳努力；微信重试时不重复计数）
    if (opts?.recordUnmatched !== false) {
      try {
        await logUnmatchedKeyword(accountId, tenantId, input.text);
      } catch {
        /* ignore */
      }
    }
    const [def] = await db
      .select()
      .from(mpAutoReplies)
      .where(
        and(
          eq(mpAutoReplies.accountId, accountId),
          eq(mpAutoReplies.replyType, 'default'),
          eq(mpAutoReplies.status, 'enabled'),
        ),
      )
      .limit(1);
    return def ? toResolved(def) : null;
  }
  return null;
}

// ─── 未命中热词查询/清理 ────────────────────────────────────────────────────────
export async function listMpUnmatchedKeywords(accountId: number, page: number, pageSize: number) {
  await ensureMpAccountExists(accountId);
  const where = buildWhere(and(eq(mpUnmatchedKeywords.accountId, accountId), tenantScope(mpUnmatchedKeywords)));
  return listRows({
    page,
    pageSize,
    table: mpUnmatchedKeywords,
    where,
    orderBy: [desc(mpUnmatchedKeywords.count), desc(mpUnmatchedKeywords.lastAt)],
    map: mapMpUnmatchedKeyword,
  });
}

export async function deleteMpUnmatchedKeyword(id: number): Promise<void> {
  const [row] = await db
    .select({ id: mpUnmatchedKeywords.id })
    .from(mpUnmatchedKeywords)
    .where(and(eq(mpUnmatchedKeywords.id, id), tenantScope(mpUnmatchedKeywords)))
    .limit(1);
  requireRow(row, '记录不存在');
  await db.delete(mpUnmatchedKeywords).where(eq(mpUnmatchedKeywords.id, id));
}
