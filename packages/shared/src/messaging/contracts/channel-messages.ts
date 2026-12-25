import * as z from 'zod';
import { chatMessageExtraSchema } from '../../chat/contracts/chat-messages';
import { idParam, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { audienceEstimateSchema, publishChannelSchema } from '../../mp/validation';
import { CHANNEL_MESSAGE_STATUSES, CHANNEL_MESSAGE_TYPES } from '../constants';
import { createChannelTemplateSchema, updateChannelTemplateSchema } from '../validation';
import { channelMessageSchema } from './channels';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 群发消息模板 */
export const channelMessageTemplateSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    type: z.enum(CHANNEL_MESSAGE_TYPES),
    title: z.string().nullable(),
    content: z.string(),
    extra: chatMessageExtraSchema.nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ChannelMessageTemplate' });

export type ChannelMessageTemplate = z.infer<typeof channelMessageTemplateSchema>;

export const channelAudienceEstimateSchema = z
  .object({
    count: z.int().meta({ description: '预估受众人数' }),
  })
  .meta({ id: 'ChannelAudienceEstimate' });

export type ChannelAudienceEstimate = z.infer<typeof channelAudienceEstimateSchema>;

// ─── 查询参数 ────────────────────────────────────────────────────────────────

export const channelAdminMessageListQuery = paginationQuery.extend({
  status: queryEnum(CHANNEL_MESSAGE_STATUSES),
});

// ─── 契约：群发 / 消息记录管理 / 群发模板 ─────────────────────────────────────

export const channelMessageContract = defineContract(
  '/api/channels',
  {
    publish: op.post('/{id}/publish', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '频道群发',
      params: idParam,
      body: publishChannelSchema,
      response: channelMessageSchema,
      summary: '向频道群发消息',
      command: { type: 'channels.id.publish.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    testSend: op.post('/{id}/test-send', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '测试发送频道消息',
      params: idParam,
      body: publishChannelSchema,
      response: channelMessageSchema,
      summary: '测试发送（仅发给本人）',
      command: { type: 'channels.id.test.send.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    audienceEstimate: op.post('/audience-estimate', {
      command: { type: 'messaging.channels.audience-estimate', execution: 'sync', idempotency: 'natural' },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      body: audienceEstimateSchema,
      response: channelAudienceEstimateSchema,
      summary: '预估群发受众人数',
    }),
    adminMessages: op.get('/admin/{id}/messages', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      params: idParam,
      query: channelAdminMessageListQuery,
      response: paginated(channelMessageSchema),
      summary: '频道群发消息记录（含草稿 / 定时）',
    }),
    updateDraft: op.put('/admin/messages/{id}', {
      command: {
        type: 'messaging.channels.update-draft',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '编辑草稿消息',
      params: idParam,
      body: publishChannelSchema,
      response: channelMessageSchema,
      summary: '编辑草稿 / 定时消息',
    }),
    removeDraft: op.delete('/admin/messages/{id}', {
      command: {
        type: 'messaging.channels.remove-draft',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '删除草稿消息',
      params: idParam,
      summary: '删除草稿 / 取消定时',
    }),
    publishDraftNow: op.post('/admin/messages/{id}/publish', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '立即发送草稿',
      params: idParam,
      response: channelMessageSchema,
      summary: '立即发送草稿 / 定时消息',
      command: {
        type: 'channels.admin.messages.id.publish.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    retract: op.post('/admin/messages/{id}/retract', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '撤回消息',
      params: idParam,
      summary: '撤回已发送的群发 / 客服消息',
      command: {
        type: 'channels.admin.messages.id.retract.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    templates: op.get('/templates', {
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      response: z.array(channelMessageTemplateSchema),
      summary: '群发消息模板列表',
    }),
    createTemplate: op.post('/templates', {
      command: {
        type: 'messaging.channels.create-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '新建群发模板',
      body: createChannelTemplateSchema,
      response: channelMessageTemplateSchema,
      summary: '新建群发模板',
    }),
    updateTemplate: op.put('/templates/{id}', {
      command: {
        type: 'messaging.channels.update-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '编辑群发模板',
      params: idParam,
      body: updateChannelTemplateSchema,
      response: channelMessageTemplateSchema,
      summary: '编辑群发模板',
    }),
    removeTemplate: op.delete('/templates/{id}', {
      command: {
        type: 'messaging.channels.remove-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { platformOnly: 'multi-tenant', permission: 'channel:message:publish' },
      audit: '删除群发模板',
      params: idParam,
      summary: '删除群发模板',
    }),
  },
  { auditModule: '消息渠道', tags: ['Channels'] },
);
