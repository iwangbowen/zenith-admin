import * as z from 'zod';
import {
  auditFieldsSchema,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { MP_FAN_SUBSCRIBES, MP_FAN_SUBSCRIBE_OPTIONS } from '../constants';
import { bindMpFanMemberSchema, blacklistMpFansSchema, mpAccountIdBody, updateMpFanSchema } from '../validation';
import { mpAccountIdQuery } from './common';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const mpFanSchema = z
  .object({
    id: z.int(),
    accountId: z.int(),
    openid: z.string(),
    nickname: z.string().nullable(),
    avatar: z.string().nullable(),
    sex: z.int().meta({ description: '0 未知 / 1 男 / 2 女' }),
    country: z.string().nullable(),
    province: z.string().nullable(),
    city: z.string().nullable(),
    language: z.string().nullable(),
    subscribe: z.enum(MP_FAN_SUBSCRIBES),
    subscribeTime: z.string().nullable(),
    remark: z.string().nullable(),
    tagIds: z.array(z.int()).meta({ description: '本地标签 ID 列表' }),
    unionid: z.string().nullable(),
    memberId: z.int().nullable().meta({ description: '已绑定的会员 ID' }),
    blacklisted: z.boolean(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'MpFan' });

export type MpFan = z.infer<typeof mpFanSchema>;

export const mpFanSyncResultSchema = z
  .object({
    success: z.boolean(),
    synced: z.int(),
    total: z.int(),
  })
  .meta({ id: 'MpFanSyncResult' });

export type MpFanSyncResult = z.infer<typeof mpFanSyncResultSchema>;

export const mpFanBlacklistResultSchema = z
  .object({
    success: z.boolean(),
    count: z.int(),
  })
  .meta({ id: 'MpFanBlacklistResult' });

export type MpFanBlacklistResult = z.infer<typeof mpFanBlacklistResultSchema>;

// ─── 查询参数 ────────────────────────────────────────────────────────────────

export const mpFanSortFields = ['nickname', 'subscribeTime'] as const;

export const mpFanListQuery = paginationQuery.extend({
  sortBy: z.enum(mpFanSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  ...mpAccountIdQuery.shape,
  keyword: keywordQuery('昵称 / openid / 备注'),
  subscribe: queryEnum(MP_FAN_SUBSCRIBES, { options: MP_FAN_SUBSCRIBE_OPTIONS }),
  tagId: idQuery('按本地标签筛选'),
  blacklisted: queryBool('黑名单；是否在黑名单', { labels: ['黑名单', '正常'] }),
});

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const mpFanContract = defineContract(
  '/api/mp/fans',
  {
    list: op.get('/', {
      access: { permission: 'mp:fan:list' },
      query: mpFanListQuery,
      response: paginated(mpFanSchema),
      summary: '粉丝列表',
    }),
    sync: op.post('/sync', {
      access: { permission: 'mp:fan:sync' },
      audit: '同步公众号粉丝',
      body: mpAccountIdBody,
      response: mpFanSyncResultSchema,
      summary: '从微信同步粉丝',
      command: { type: 'mp.fans.sync.post', execution: 'durable', idempotency: 'required' },
    }),
    blacklist: op.post('/blacklist', {
      access: { permission: 'mp:fan:blacklist' },
      audit: '拉黑粉丝',
      body: blacklistMpFansSchema,
      response: mpFanBlacklistResultSchema,
      summary: '批量拉黑粉丝',
      command: { type: 'mp.fans.blacklist.post', execution: 'durable', idempotency: 'required' },
    }),
    unblacklist: op.post('/unblacklist', {
      access: { permission: 'mp:fan:blacklist' },
      audit: '移出黑名单',
      body: blacklistMpFansSchema,
      response: mpFanBlacklistResultSchema,
      summary: '批量移出黑名单',
      command: { type: 'mp.fans.unblacklist.post', execution: 'durable', idempotency: 'required' },
    }),
    syncBlacklist: op.post('/sync-blacklist', {
      access: { permission: 'mp:fan:blacklist' },
      audit: '同步黑名单',
      body: mpAccountIdBody,
      response: mpFanSyncResultSchema,
      summary: '从微信同步黑名单',
      command: { type: 'mp.fans.sync.blacklist.post', execution: 'durable', idempotency: 'required' },
    }),
    update: op.put('/{id}', {
      command: { type: 'mp.fans.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:fan:update' },
      audit: '更新公众号粉丝',
      params: idParam,
      body: updateMpFanSchema,
      response: mpFanSchema,
      summary: '更新粉丝备注/标签',
    }),
    createMember: op.post('/{id}/create-member', {
      command: { type: 'mp.fans.create-member', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:fan:bind' },
      audit: '粉丝创建会员',
      params: idParam,
      response: mpFanSchema,
      summary: '为粉丝创建并绑定会员',
    }),
    bindMember: op.post('/{id}/bind-member', {
      command: { type: 'mp.fans.bind-member', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:fan:bind' },
      audit: '粉丝绑定会员',
      params: idParam,
      body: bindMpFanMemberSchema,
      response: mpFanSchema,
      summary: '绑定粉丝到已有会员',
    }),
    unbindMember: op.post('/{id}/unbind-member', {
      command: { type: 'mp.fans.unbind-member', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:fan:bind' },
      audit: '粉丝解绑会员',
      params: idParam,
      response: mpFanSchema,
      summary: '解绑粉丝会员',
    }),
  },
  { auditModule: '公众号粉丝', tags: ['公众号粉丝'] },
);
