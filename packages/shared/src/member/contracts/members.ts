import * as z from 'zod';
import {
  dateRangeBound,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { sensitive } from '../../core/sensitive';
import { LOGIN_STATUSES } from '../../identity/constants';
import { MEMBER_STATUSES } from '../constants';
import {
  adjustMemberGrowthSchema,
  adminMakeupCheckinSchema,
  adminResetMemberPasswordSchema,
  batchAddMemberTagsSchema,
  batchUpdateMemberLevelSchema,
  batchUpdateMemberStatusSchema,
  createMemberSchema,
  setMemberStatusSchema,
  setMemberTagsSchema,
  updateMemberSchema,
} from '../validation';
import { makeupCheckinResultSchema } from './member-checkins';
import { memberPointAccountSchema, memberPointTransactionSchema } from './member-points';
import { memberTagBriefSchema } from './member-tags';
import { memberWalletSchema, memberWalletTransactionSchema } from './member-wallets';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const memberSchema = z
  .object({
    id: z.int(),
    username: z.string().nullable(),
    phone: sensitive(z.string().nullable(), 'phone'),
    email: sensitive(z.string().nullable(), 'email'),
    nickname: z.string(),
    avatar: z.string().nullable(),
    gender: z.string().nullable(),
    birthday: z.string().nullable(),
    status: z.enum(MEMBER_STATUSES),
    levelId: z.int().nullable(),
    levelName: z.string().nullable(),
    vipExpireAt: z.string().nullable().meta({ description: '付费会员（VIP）到期时间，null = 未开通' }),
    deactivationRequestedAt: z
      .string()
      .nullable()
      .optional()
      .meta({ description: '账号请求注销的时间，已有值时停止受理新业务' }),
    growthValue: z.int(),
    experience: z.int(),
    registerSource: z.string(),
    registerIp: z.string().nullable(),
    lastLoginAt: z.string().nullable(),
    lastLoginIp: z.string().nullable(),
    remark: z.string().nullable(),
    hasPassword: z.boolean().meta({ description: '是否已设置登录密码' }),
    pointBalance: z.int().optional().meta({ description: '积分余额（列表 / 详情附加）' }),
    walletBalance: z.int().optional().meta({ description: '钱包余额（分，列表 / 详情附加）' }),
    tags: z.array(memberTagBriefSchema).optional().meta({ description: '会员标签（后台列表 / 详情附加）' }),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'Member' });

export type Member = z.infer<typeof memberSchema>;

/** 会员轻量下拉选项（积分 / 钱包调整、发券时搜索选择） */
export const memberOptionSchema = z
  .object({
    id: z.int(),
    nickname: z.string(),
    phone: sensitive(z.string().nullable(), 'phone'),
    username: z.string().nullable(),
    levelName: z.string().nullable(),
  })
  .meta({ id: 'MemberOption' });

export type MemberOption = z.infer<typeof memberOptionSchema>;

export const memberLoginLogSchema = z
  .object({
    id: z.int(),
    memberId: z.int().nullable(),
    memberNickname: z.string().nullable().optional().meta({ description: '会员昵称（后台跨会员查询附加）' }),
    ip: z.string().nullable(),
    location: z.string().nullable(),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    userAgent: z.string().nullable(),
    status: z.enum(LOGIN_STATUSES),
    message: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'MemberLoginLog' });

export type MemberLoginLog = z.infer<typeof memberLoginLogSchema>;

/** 会员概览（后台详情侧滑） */
export const memberOverviewSchema = z
  .object({
    member: memberSchema,
    points: memberPointAccountSchema,
    wallet: memberWalletSchema,
    recentPointTxs: z.array(memberPointTransactionSchema),
    recentWalletTxs: z.array(memberWalletTransactionSchema),
    recentLoginLogs: z.array(memberLoginLogSchema),
    activeCouponCount: z.int(),
    loginLogCount: z.int(),
    checkinTotal: z.int(),
    inviteCode: z.string().nullable(),
    inviter: z.object({ id: z.int(), nickname: z.string() }).nullable(),
    invitedCount: z.int(),
    mpFans: z.array(z.object({ id: z.int(), nickname: z.string().nullable(), openid: z.string() })),
  })
  .meta({ id: 'MemberOverview' });

export type MemberOverview = z.infer<typeof memberOverviewSchema>;

// ─── 契约（后台） ────────────────────────────────────────────────────────────

export const memberSortFields = ['createdAt', 'pointBalance', 'walletBalance'] as const;

export const memberListQuery = paginationQuery.extend({
  sortBy: z.enum(memberSortFields).optional().meta({ description: '排序字段，默认按会员 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('昵称 / 手机号 / 用户名 / 邮箱'),
  status: queryEnum(MEMBER_STATUSES),
  levelId: idQuery(),
  tagId: idQuery(),
});

export const memberOptionsQuery = z.object({
  keyword: keywordQuery(),
});

export const memberLoginLogSortFields = ['createdAt'] as const;

export const memberLoginLogListQuery = paginationQuery.extend({
  sortBy: z.enum(memberLoginLogSortFields).optional().meta({ description: '排序字段，默认按登录时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('会员昵称 / 手机号 / 用户名', {
    description: '按会员昵称 / 手机号 / 用户名模糊匹配；纯数字额外按会员 ID 精确匹配',
  }),
  status: queryEnum(LOGIN_STATUSES),
  dateStart: dateRangeBound('起始日期'),
  dateEnd: dateRangeBound('结束日期', 'end'),
});

export const memberContract = defineContract(
  '/api/members',
  {
    batchStatus: op.put('/batch-status', {
      command: {
        type: 'member.batch-status',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '批量更改会员状态', module: '会员管理' },
      body: batchUpdateMemberStatusSchema,
      summary: '批量更改会员状态',
    }),
    batchLevel: op.put('/batch-level', {
      command: {
        type: 'member.batch-level',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '批量调整会员等级', module: '会员管理' },
      body: batchUpdateMemberLevelSchema,
      summary: '批量调整会员等级',
    }),
    batchTags: op.put('/batch-tags', {
      command: {
        type: 'member.batch-tags',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '批量打标签', module: '会员管理' },
      body: batchAddMemberTagsSchema,
      summary: '批量为会员追加标签',
    }),
    overview: op.get('/{id}/overview', {
      access: { permission: 'member:member:list' },
      params: idParam,
      response: memberOverviewSchema,
      summary: '会员概览（详情侧滑）',
    }),
    list: op.get('/', {
      access: { permission: 'member:member:list' },
      query: memberListQuery,
      response: paginated(memberSchema),
      summary: '会员列表',
    }),
    options: op.get('/options', {
      access: { permission: 'member:member:list' },
      query: memberOptionsQuery,
      response: z.array(memberOptionSchema),
      summary: '会员搜索下拉（轻量，最多 20 条）',
    }),
    loginLogs: op.get('/login-logs', {
      access: { permission: 'member:loginlog:list' },
      query: memberLoginLogListQuery,
      response: paginated(memberLoginLogSchema),
      summary: '会员登录日志',
    }),
    makeupCheckin: op.post('/{id}/checkin/makeup', {
      command: {
        type: 'member.checkin.makeup',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:checkin:makeup' },
      audit: { description: '会员补签', module: '会员签到' },
      params: idParam,
      body: adminMakeupCheckinSchema,
      response: makeupCheckinResultSchema,
      summary: '会员补签',
    }),
    adjustGrowth: op.post('/{id}/growth', {
      access: { permission: 'member:member:update' },
      audit: { description: '调整会员成长值', module: '会员管理' },
      params: idParam,
      body: adjustMemberGrowthSchema,
      response: memberSchema,
      summary: '调整会员成长值（自动按阈值重定级）',
      command: { type: 'member.growth.adjust', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    setTags: op.put('/{id}/tags', {
      command: {
        type: 'member.tags-set',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '设置会员标签', module: '会员管理' },
      params: idParam,
      body: setMemberTagsSchema,
      response: memberSchema,
      summary: '设置会员标签（覆盖式）',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'member:member:list' },
      params: idParam,
      response: memberSchema,
      summary: '会员详情',
    }),
    create: op.post('/', {
      command: {
        type: 'member.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:create' },
      audit: { description: '创建会员', module: '会员管理' },
      body: createMemberSchema,
      response: memberSchema,
      summary: '创建会员',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'member.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '更新会员', module: '会员管理' },
      params: idParam,
      body: updateMemberSchema,
      response: memberSchema,
      summary: '更新会员',
    }),
    setStatus: op.put('/{id}/status', {
      command: {
        type: 'member.status-set',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '设置会员状态', module: '会员管理' },
      params: idParam,
      body: setMemberStatusSchema,
      response: memberSchema,
      summary: '设置会员状态',
    }),
    resetPassword: op.post('/{id}/reset-password', {
      command: {
        type: 'member.password-reset',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:update' },
      audit: { description: '重置会员密码', module: '会员管理' },
      params: idParam,
      body: adminResetMemberPasswordSchema,
      summary: '重置会员密码',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'member.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:member:delete' },
      audit: { description: '删除会员', module: '会员管理' },
      params: idParam,
      summary: '删除会员（软删除）',
    }),
  },
  { tags: ['会员管理'] },
);
