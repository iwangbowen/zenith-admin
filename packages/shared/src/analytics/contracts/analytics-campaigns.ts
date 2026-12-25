import * as z from 'zod';
import { auditFieldsSchema, idParam, idQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { asyncTaskSchema } from '../../tasks/contracts/async-tasks';
import {
  ANALYTICS_CAMPAIGN_CHANNELS,
  ANALYTICS_CAMPAIGN_DELIVERY_STATUSES,
  ANALYTICS_CAMPAIGN_STATUSES,
} from '../constants';
import { createAnalyticsCampaignSchema, updateAnalyticsCampaignSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const analyticsSegmentCampaignSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    segmentId: z.int(),
    segmentName: z.string().nullable(),
    name: z.string(),
    channel: z.enum(ANALYTICS_CAMPAIGN_CHANNELS),
    templateId: z.int().nullable(),
    webhookUrl: z.string().nullable(),
    landingUrl: z
      .string()
      .nullable()
      .meta({ description: '落地页地址：执行时自动生成短链并注入模板变量 {{shortUrl}}' }),
    shortUrl: z.string().nullable().meta({ description: '落地页短链（已执行过且配置了落地页时回显）' }),
    clickCount: z.int().nullable().meta({ description: '落地页短链累计点击' }),
    conversionEvent: z.string().nullable().meta({ description: '目标转化事件名' }),
    attributionWindowHours: z.int().meta({ description: '投递后归因窗口（小时）' }),
    convertedCount: z.int().optional().meta({ description: '窗口内完成目标转化的人数（列表页按当前投递计算）' }),
    conversionRate: z.number().optional().meta({ description: 'convertedCount / sentCount，百分比' }),
    status: z.enum(ANALYTICS_CAMPAIGN_STATUSES),
    totalCount: z.int(),
    sentCount: z.int(),
    failedCount: z.int(),
    queuedCount: z.int().optional(),
    skippedCount: z.int().optional(),
    lastRunAt: z.string().nullable(),
    lastError: z.string().nullable(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'AnalyticsSegmentCampaign' });

export type AnalyticsSegmentCampaign = z.infer<typeof analyticsSegmentCampaignSchema>;

const campaignPreviewSchema = z
  .object({
    ruleVersion: z.int().positive(),
    snapshotVersion: z.int().positive(),
    total: z.int().nonnegative(),
    eligible: z.int().nonnegative(),
    skipped: z.int().nonnegative(),
    snapshotAt: z.string().nullable(),
    templateVariables: z.array(z.string()).meta({ description: '投递前需要填写的模板变量' }),
  })
  .meta({ id: 'AnalyticsCampaignPreview' });

const campaignDeliverySchema = z
  .object({
    id: z.int(),
    distinctId: z.string(),
    status: z.enum(ANALYTICS_CAMPAIGN_DELIVERY_STATUSES),
    attempts: z.int().nonnegative(),
    reason: z.string().nullable(),
  })
  .meta({ id: 'AnalyticsCampaignDelivery' });

export type AnalyticsCampaignPreview = z.infer<typeof campaignPreviewSchema>;
export type AnalyticsCampaignDelivery = z.infer<typeof campaignDeliverySchema>;

export const analyticsCampaignTemplateValuesSchema = z.record(z.string(), z.string());

const campaignExecuteBody = campaignPreviewSchema.pick({ ruleVersion: true, snapshotVersion: true }).extend({
  templateVariables: analyticsCampaignTemplateValuesSchema.optional(),
});
// ─── 契约 ────────────────────────────────────────────────────────────────────

export const analyticsCampaignListQuery = paginationQuery.extend({
  segmentId: idQuery(),
  status: queryEnum(ANALYTICS_CAMPAIGN_STATUSES),
});

export const analyticsCampaignContract = defineContract(
  '/api/analytics',
  {
    campaigns: op.get('/campaigns', {
      access: { permission: 'analytics:data:view' },
      query: analyticsCampaignListQuery,
      response: paginated(analyticsSegmentCampaignSchema),
      summary: '分群触达活动列表',
    }),
    createCampaign: op.post('/campaigns', {
      command: {
        type: 'analytics.analytics.create-campaign',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'analytics:manage' },
      audit: '创建分群触达活动',
      body: createAnalyticsCampaignSchema,
      response: analyticsSegmentCampaignSchema,
      summary: '创建分群触达活动',
    }),
    updateCampaign: op.put('/campaigns/{id}', {
      command: {
        type: 'analytics.analytics.update-campaign',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'analytics:manage' },
      audit: '更新分群触达活动',
      params: idParam,
      body: updateAnalyticsCampaignSchema,
      response: analyticsSegmentCampaignSchema,
      summary: '更新分群触达活动',
    }),
    removeCampaign: op.delete('/campaigns/{id}', {
      command: {
        type: 'analytics.analytics.remove-campaign',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'analytics:manage' },
      audit: '删除分群触达活动',
      params: idParam,
      summary: '删除分群触达活动',
    }),
    previewCampaign: op.get('/campaigns/{id}/preview', {
      access: { permission: 'analytics:manage' },
      params: idParam,
      response: campaignPreviewSchema,
      summary: '预览触达名单及渠道资格',
    }),
    campaignDeliveries: op.get('/campaigns/{id}/deliveries', {
      access: { permission: 'analytics:manage' },
      params: idParam,
      query: paginationQuery,
      response: paginated(campaignDeliverySchema),
      summary: '触达收件人投递结果',
    }),
    executeCampaign: op.post('/campaigns/{id}/execute', {
      access: { permission: 'analytics:manage' },
      audit: '提交分群触达任务',
      params: idParam,
      body: campaignExecuteBody,
      response: asyncTaskSchema,
      summary: '执行或重试失败的分群触达投递',
      command: {
        type: 'analytics.campaigns.id.execute.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
  },
  { auditModule: '行为分析', tags: ['Analytics'] },
);
