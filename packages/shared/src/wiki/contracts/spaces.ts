import * as z from 'zod';
import {
  auditFieldsSchema,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { WIKI_SPACE_MEMBER_ROLES, WIKI_SPACE_VISIBILITIES, WIKI_SPACE_VISIBILITY_OPTIONS } from '../constants';
import { createWikiSpaceSchema, saveWikiSpaceMembersSchema, updateWikiSpaceSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const wikiSpaceSchema = z
  .object({
    id: z.int(),
    name: z.string().meta({ example: '公司制度' }),
    description: z.string().nullable(),
    icon: z.string().nullable(),
    visibility: z.enum(WIKI_SPACE_VISIBILITIES),
    status: entityStatusSchema,
    sort: z.int(),
    aiSyncEnabled: z.boolean(),
    tenantId: z.int().nullable(),
    memberCount: z.int().optional().meta({ description: '成员数（列表返回）' }),
    docCount: z.int().optional().meta({ description: '未删除文档数（列表返回）' }),
    myRole: z
      .enum(WIKI_SPACE_MEMBER_ROLES)
      .nullable()
      .optional()
      .meta({ description: '当前用户在该空间的有效角色（详情 / 我可访问的空间返回）；null = 非成员' }),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'WikiSpace' });

export type WikiSpace = z.infer<typeof wikiSpaceSchema>;

export const wikiSpaceMemberSchema = z
  .object({
    spaceId: z.int(),
    userId: z.int(),
    role: z.enum(WIKI_SPACE_MEMBER_ROLES),
    username: z.string().optional(),
    nickname: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'WikiSpaceMember' });

export type WikiSpaceMember = z.infer<typeof wikiSpaceMemberSchema>;

/** 可 @ 提及用户：仅 id + 昵称，供评论区在无全量用户目录权限时选用 */
export const wikiMentionableUserSchema = z
  .object({
    id: z.int(),
    nickname: z.string(),
  })
  .meta({ id: 'WikiMentionableUser' });

export type WikiMentionableUser = z.infer<typeof wikiMentionableUserSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const wikiSpaceSortFields = ['name', 'createdAt'] as const;

export const wikiSpaceListQuery = paginationQuery.extend({
  sortBy: z.enum(wikiSpaceSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  keyword: keywordQuery('名称 / 描述'),
  visibility: queryEnum(WIKI_SPACE_VISIBILITIES, { options: WIKI_SPACE_VISIBILITY_OPTIONS }),
  status: entityStatusQuery,
});

export const wikiSpaceContract = defineContract(
  '/api/wiki/spaces',
  {
    list: op.get('/', {
      access: { permission: 'wiki:space:list' },
      query: wikiSpaceListQuery,
      response: paginated(wikiSpaceSchema),
      summary: '知识空间列表',
    }),
    my: op.get('/my', {
      access: { permission: 'wiki:doc:list' },
      response: z.array(wikiSpaceSchema),
      summary: '我可访问的空间（文档中心侧栏）',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'wiki:space:list' },
      params: idParam,
      response: wikiSpaceSchema,
      summary: '空间详情',
    }),
    create: op.post('/', {
      command: { type: 'wiki.wiki.spaces.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'wiki:space:create' },
      audit: '创建知识空间',
      body: createWikiSpaceSchema,
      response: wikiSpaceSchema,
      summary: '创建空间',
    }),
    update: op.put('/{id}', {
      access: { permission: 'wiki:space:edit' },
      audit: '更新知识空间',
      params: idParam,
      body: updateWikiSpaceSchema,
      response: wikiSpaceSchema,
      summary: '更新空间',
      command: { type: 'wiki.spaces.id.put', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    remove: op.delete('/{id}', {
      command: { type: 'wiki.wiki.spaces.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'wiki:space:delete' },
      audit: '删除知识空间',
      params: idParam,
      summary: '删除空间',
    }),
    listMembers: op.get('/{id}/members', {
      access: { permission: 'wiki:space:list' },
      params: idParam,
      response: z.array(wikiSpaceMemberSchema),
      summary: '空间成员列表',
    }),
    saveMembers: op.put('/{id}/members', {
      command: {
        type: 'wiki.wiki.spaces.save-members',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'wiki:space:grant' },
      audit: '分配空间成员',
      params: idParam,
      body: saveWikiSpaceMembersSchema,
      summary: '保存空间成员（全量替换）',
    }),
    mentionableUsers: op.get('/{id}/mentionable-users', {
      access: { permission: 'wiki:doc:list' },
      params: idParam,
      response: z.array(wikiMentionableUserSchema),
      summary: '空间内可 @ 提及的用户（私有空间仅成员，公开空间为同租户启用用户）',
    }),
  },
  { auditModule: '知识中心', tags: ['知识中心-空间'] },
);
