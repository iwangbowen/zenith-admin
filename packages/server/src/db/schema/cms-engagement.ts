import { pgTable, varchar, integer, boolean, primaryKey, text, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns } from './core';
import { members } from './member';
import {
  cmsCommentStatusEnum,
  cmsDeviceTypeEnum,
  cmsInteractionCaptchaPolicyEnum,
  cmsInteractionKindEnum,
  cmsInteractionParticipantScopeEnum,
  cmsInteractionQuestionTypeEnum,
  cmsInteractionRepeatPolicyEnum,
  cmsInteractionResultVisibilityEnum,
  cmsInteractionStatusEnum,
  cmsSubscriptionSubjectTypeEnum,
} from './cms-enums';
import { cmsSites } from './cms-site-models';
import { cmsContents } from './cms-contents';

// ─── CMS 易错词库（编辑辅助：常见错误词 → 正确词，编辑器检查一键替换）────────────
export const cmsErrorProneWords = pgTable('cms_error_prone_words', {
  id: idColumn(),
  word: varchar({ length: 50 }).notNull().unique(),
  correction: varchar({ length: 50 }).notNull(),
  status: statusColumn(),
  remark: remarkColumn(200),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CmsErrorProneWordRow = typeof cmsErrorProneWords.$inferSelect;

// ═══ P3 会员互动 ═══════════════════════════════════════════════════════════════

// ─── 内容点赞（会员×内容唯一；计数冗余在 cms_contents.like_count）────────────────
export const cmsContentLikes = pgTable(
  'cms_content_likes',
  {
    memberId: integer()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.contentId] }), index('cms_content_likes_content_idx').on(t.contentId)],
);

export type CmsContentLikeRow = typeof cmsContentLikes.$inferSelect;

// ─── 内容收藏（会员×内容唯一；计数冗余在 cms_contents.favorite_count）───────────
export const cmsContentFavorites = pgTable(
  'cms_content_favorites',
  {
    memberId: integer()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.contentId] }),
    index('cms_content_favorites_content_idx').on(t.contentId),
    index('cms_content_favorites_member_idx').on(t.memberId, t.createdAt),
  ],
);

export type CmsContentFavoriteRow = typeof cmsContentFavorites.$inferSelect;

// ─── 会员浏览历史（会员×内容去重累计；每人保留最近 100 条由 service 裁剪）─────────
export const cmsMemberViewHistory = pgTable(
  'cms_member_view_history',
  {
    id: idColumn(),
    memberId: integer()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 重复浏览累计次数 */
    viewCount: integer().notNull().default(1),
    ...timestampColumns(),
  },
  (t) => [
    index('cms_member_view_history_content_idx').on(t.contentId),
    uniqueIndex('cms_member_view_history_uq').on(t.memberId, t.contentId),
    index('cms_member_view_history_member_idx').on(t.memberId, t.updatedAt),
  ],
);

export type CmsMemberViewHistoryRow = typeof cmsMemberViewHistory.$inferSelect;

// ─── CMS 会员订阅（取消采用 inactive 留痕，保留首次积分幂等事实）────────────────
export const cmsMemberSubscriptions = pgTable(
  'cms_member_subscriptions',
  {
    id: idColumn(),
    memberId: integer()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    subjectType: cmsSubscriptionSubjectTypeEnum().notNull(),
    /** site/channel 使用十进制 ID 字符串；author 使用 NFKC + trim + lowercase 后的稳定键。 */
    subjectKey: varchar({ length: 255 }).notNull(),
    /** site/channel 的实体 ID；author 为 null。 */
    subjectId: integer(),
    /** 展示文本快照，不参与唯一性判定。 */
    subjectLabel: varchar({ length: 255 }).notNull(),
    notificationEnabled: boolean().notNull().default(true),
    active: boolean().notNull().default(true),
    /** 首次有效订阅积分已发放的持久化标记；取消/重新关注不会清除。 */
    pointsAwardedAt: timestamptz(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_member_subscriptions_subject_uq').on(t.memberId, t.siteId, t.subjectType, t.subjectKey),
    index('cms_member_subscriptions_member_idx').on(t.memberId, t.active, t.createdAt),
    index('cms_member_subscriptions_subject_idx').on(t.siteId, t.subjectType, t.subjectKey, t.active),
  ],
);

export type CmsMemberSubscriptionRow = typeof cmsMemberSubscriptions.$inferSelect;

// ═══ Stage 4：统一互动问卷（survey / poll）══════════════════════════════════════

export const cmsInteractions = pgTable(
  'cms_interactions',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    code: varchar({ length: 50 }).notNull(),
    kind: cmsInteractionKindEnum().notNull(),
    title: varchar({ length: 200 }).notNull(),
    description: text(),
    status: cmsInteractionStatusEnum().notNull().default('draft'),
    participantScope: cmsInteractionParticipantScopeEnum().notNull().default('anonymous'),
    repeatPolicy: cmsInteractionRepeatPolicyEnum().notNull().default('once_per_ip'),
    resultVisibility: cmsInteractionResultVisibilityEnum().notNull().default('after_submit'),
    captchaPolicy: cmsInteractionCaptchaPolicyEnum().notNull().default('inherit'),
    turnstileSiteKey: varchar({ length: 200 }),
    turnstileSecret: varchar({ length: 500 }),
    thankYouMessage: varchar({ length: 500 }).notNull().default('感谢您的参与！'),
    startAt: timestamptz(),
    endAt: timestamptz(),
    responseCount: integer().notNull().default(0),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('cms_interactions_site_code_uq').on(t.siteId, t.code),
    index('cms_interactions_site_status_idx').on(t.siteId, t.status, t.kind),
  ],
);

export type CmsInteractionRow = typeof cmsInteractions.$inferSelect;

export const cmsInteractionQuestions = pgTable(
  'cms_interaction_questions',
  {
    id: idColumn(),
    interactionId: integer()
      .notNull()
      .references(() => cmsInteractions.id, { onDelete: 'cascade' }),
    label: varchar({ length: 200 }).notNull(),
    type: cmsInteractionQuestionTypeEnum().notNull().default('single'),
    required: boolean().notNull().default(true),
    options: jsonb().$type<{ id: string; label: string; value: string }[]>().notNull().default([]),
    minChoices: integer().notNull().default(1),
    maxChoices: integer().notNull().default(1),
    sort: sortColumn(),
    /** 单选/多选题是否提供「其他 ___」自由填空；答案形如 `__other__:自由文本` */
    allowOther: boolean().notNull().default(false),
    otherLabel: varchar({ length: 50 }),
    /** 评分题上限（NPS 固定 0-10，不读此字段） */
    ratingMax: integer().notNull().default(5),
    /** 矩阵题的行；列复用 options，答案形如 `rowId::optionValue` */
    matrixRows: jsonb().$type<{ id: string; label: string }[]>().notNull().default([]),
    /** 分页问卷页码，从 1 开始 */
    pageNo: integer().notNull().default(1),
    /** 条件显示规则；null 表示始终显示 */
    visibleWhen: jsonb().$type<{ questionIndex: number; op: 'any' | 'none'; values: string[] } | null>(),
  },
  (t) => [index('cms_interaction_questions_parent_idx').on(t.interactionId, t.sort)],
);

export type CmsInteractionQuestionRow = typeof cmsInteractionQuestions.$inferSelect;

export const cmsInteractionResponses = pgTable(
  'cms_interaction_responses',
  {
    id: idColumn(),
    interactionId: integer()
      .notNull()
      .references(() => cmsInteractions.id, { onDelete: 'cascade' }),
    memberId: integer().references(() => members.id, { onDelete: 'set null' }),
    visitorHash: varchar({ length: 64 }).notNull(),
    ipHash: varchar({ length: 64 }).notNull(),
    /** once_per_member / once_per_ip 的数据库去重键；multiple 为 null。 */
    repeatKey: varchar({ length: 80 }),
    /** 显式请求幂等键的摘要；同一互动内唯一。 */
    requestKey: varchar({ length: 64 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('cms_interaction_responses_parent_time_idx').on(t.interactionId, t.createdAt, t.id),
    index('cms_interaction_responses_member_idx').on(t.memberId, t.createdAt),
    uniqueIndex('cms_interaction_responses_repeat_uq')
      .on(t.interactionId, t.repeatKey)
      .where(sql`${t.repeatKey} is not null`),
    uniqueIndex('cms_interaction_responses_request_uq')
      .on(t.interactionId, t.requestKey)
      .where(sql`${t.requestKey} is not null`),
  ],
);

export type CmsInteractionResponseRow = typeof cmsInteractionResponses.$inferSelect;

export const cmsInteractionAnswers = pgTable(
  'cms_interaction_answers',
  {
    id: idColumn(),
    responseId: integer()
      .notNull()
      .references(() => cmsInteractionResponses.id, { onDelete: 'cascade' }),
    questionId: integer()
      .notNull()
      .references(() => cmsInteractionQuestions.id, { onDelete: 'cascade' }),
    value: jsonb().$type<string | string[]>().notNull(),
  },
  (t) => [
    uniqueIndex('cms_interaction_answers_response_question_uq').on(t.responseId, t.questionId),
    index('cms_interaction_answers_question_idx').on(t.questionId),
  ],
);

export type CmsInteractionAnswerRow = typeof cmsInteractionAnswers.$inferSelect;

// ─── 前台访问日志（服务端响应路径记录，静态命中同样统计；原始日志保留 90 天）──────
export const cmsVisitLogs = pgTable(
  'cms_visit_logs',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 站内相对路径（含前导 /，截断 500） */
    path: varchar({ length: 500 }).notNull(),
    /** 页面类型：home/list/detail/page/search/tag 等（渲染 kind） */
    pageKind: varchar({ length: 20 }).notNull().default('other'),
    /** 详情页关联内容（内容排行用） */
    contentId: integer(),
    /** 访客标识（ip+ua 哈希，UV 去重用） */
    visitorHash: varchar({ length: 32 }).notNull(),
    ip: varchar({ length: 64 }),
    deviceType: cmsDeviceTypeEnum().notNull().default('pc'),
    /** 来源页 Host（referrer 域名；直达为空） */
    referrerHost: varchar({ length: 255 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('cms_visit_logs_site_time_idx').on(t.siteId, t.createdAt),
    index('cms_visit_logs_content_idx')
      .on(t.contentId)
      .where(sql`${t.contentId} is not null`),
  ],
);

export type CmsVisitLogRow = typeof cmsVisitLogs.$inferSelect;

// ─── 评论（前台游客/登录会员提交，审核后展示；审核通过触发详情页增量重建）─────────
export const cmsComments = pgTable(
  'cms_comments',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    contentId: integer()
      .notNull()
      .references(() => cmsContents.id, { onDelete: 'cascade' }),
    /** 父评论 id，0 = 顶级（树形回复，前台展示两级） */
    parentId: integer().notNull().default(0),
    /** 会员评论：非空表示由登录会员提交（昵称快照仍存 nickname；会员注销后保留评论） */
    memberId: integer().references(() => members.id, { onDelete: 'set null' }),
    nickname: varchar({ length: 50 }).notNull(),
    content: text().notNull(),
    /** 点赞数（前台匿名点赞，IP 去重） */
    likeCount: integer().notNull().default(0),
    status: cmsCommentStatusEnum().notNull().default('pending'),
    /** 风控标注（规则中心名单守卫写入，如 watchlist=命中观察灰名单；null=无标注） */
    riskFlag: varchar({ length: 32 }),
    ip: varchar({ length: 64 }),
    userAgent: varchar({ length: 255 }),
    ...timestampColumns(),
  },
  (t) => [index('cms_comments_content_idx').on(t.contentId, t.status), index('cms_comments_member_idx').on(t.memberId)],
);

export type CmsCommentRow = typeof cmsComments.$inferSelect;
