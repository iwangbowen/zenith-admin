import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { escapeHtml } from '@zenith/shared/core';
import type { AnalyticsCampaignDelivery } from '@zenith/shared/analytics';
import type { NotificationChannelOptions, NotificationRecipient } from '@zenith/shared/messaging';
import { isAsyncTaskTerminal } from '@zenith/shared/tasks';
import { db } from '../../db';
import { analyticsCampaignDeliveries as deliveries, analyticsSegmentCampaigns as campaigns, emailTemplates, inAppTemplates, notificationDispatches, notificationOutbox, smsTemplates } from '../../db/schema';
import type { AnalyticsCampaignDeliveryRow, AnalyticsSegmentCampaignRow, AsyncTaskRow } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { exactTenantCondition } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import { hasPermission } from '../../lib/context';
import { renderTemplate } from '../../lib/sms-sender';
import { type TaskRunContext } from '../../lib/task-center/types';
import { mapWithConcurrency } from '../../lib/concurrency';
import { notifyWithin, processNotificationOutbox } from '../messaging/notification-outbox.service';
import { ensureShortLink } from '../short-link/short-link.service';
import { loadCampaignRecipient } from './analytics-campaign-recipients';

export function campaignDeliveryOutcome() {
  return sql<AnalyticsCampaignDelivery['status']>`CASE WHEN ${deliveries.status} = 'queued' THEN coalesce(
    (SELECT CASE ${notificationDispatches.decision} WHEN 'sent' THEN 'sent'
      WHEN 'deduped' THEN 'sent' WHEN 'failed' THEN 'failed' WHEN 'suppressed' THEN 'skipped' END
     FROM ${notificationDispatches}
     WHERE ${notificationDispatches.outboxId} = ${deliveries.outboxId}
     ORDER BY ${notificationDispatches.id} DESC LIMIT 1),
    (SELECT 'failed' FROM ${notificationOutbox} WHERE ${notificationOutbox.id} = ${deliveries.outboxId} AND ${notificationOutbox.status} = 'failed'),
    'queued'
  ) ELSE ${deliveries.status}::text END`;
}

export function campaignDeliveryReason() {
  return sql<string | null>`coalesce(${deliveries.reason}, (
    SELECT left(coalesce(${notificationDispatches.reasonDetail}, ${notificationDispatches.reasonCode}), 256)
    FROM ${notificationDispatches} WHERE ${notificationDispatches.outboxId} = ${deliveries.outboxId}
    ORDER BY ${notificationDispatches.id} DESC LIMIT 1
  ))`;
}

export async function reconcileCampaignDeliveries(executor: DbExecutor, campaignId: number) {
  const outcome = campaignDeliveryOutcome();
  await executor.update(deliveries).set({
    status: sql`(${outcome})::analytics_campaign_delivery_status`,
    reason: campaignDeliveryReason(),
    sentAt: sql`CASE WHEN (${outcome}) = 'sent' THEN COALESCE(${deliveries.sentAt}, now()) ELSE ${deliveries.sentAt} END`,
  }).where(and(eq(deliveries.campaignId, campaignId), eq(deliveries.status, 'queued'), sql`(${outcome}) <> 'queued'`));
}

async function loadMessage(campaign: AnalyticsSegmentCampaignRow) {
  const templateId = campaign.templateId ?? 0;
  if (campaign.channel === 'email') {
    const [template] = await db.select({ subject: emailTemplates.subject, content: emailTemplates.content }).from(emailTemplates)
      .where(and(eq(emailTemplates.id, templateId), exactTenantCondition(emailTemplates.tenantId, campaign.tenantId), eq(emailTemplates.status, 'enabled')));
    return { kind: 'email' as const, ...requireRow(template, '邮件模板已停用或不可用') };
  }
  if (campaign.channel === 'in_app') {
    const [template] = await db.select({ title: inAppTemplates.title, content: inAppTemplates.content, type: inAppTemplates.type }).from(inAppTemplates)
      .where(and(eq(inAppTemplates.id, templateId), exactTenantCondition(inAppTemplates.tenantId, campaign.tenantId), eq(inAppTemplates.status, 'enabled')));
    return { kind: 'inapp' as const, ...requireRow(template, '站内信模板已停用或不可用') };
  }
  if (campaign.channel === 'sms') {
    const [template] = await db.select({ id: smsTemplates.id }).from(smsTemplates)
      .where(and(eq(smsTemplates.id, templateId), exactTenantCondition(smsTemplates.tenantId, campaign.tenantId), eq(smsTemplates.status, 'enabled')));
    return { kind: 'sms' as const, templateId: requireRow(template, '短信模板已停用或不可用').id };
  }
  if (!campaign.webhookUrl) throw new Error('Webhook URL 为空');
  return { kind: 'webhook' as const, url: campaign.webhookUrl };
}

async function queueDelivery(
  tx: DbExecutor,
  campaign: AnalyticsSegmentCampaignRow,
  delivery: AnalyticsCampaignDeliveryRow,
  message: Awaited<ReturnType<typeof loadMessage>>,
  shortUrl?: string,
): Promise<number | null> {
  const scope = and(eq(deliveries.id, delivery.id), eq(deliveries.campaignId, campaign.id));
  const requiresAccount = message.kind !== 'webhook' || delivery.identityType === 'member';
  const account = requiresAccount ? await loadCampaignRecipient(tx, campaign, delivery) : undefined;
  if ((requiresAccount && !account) || (message.kind === 'email' && !account?.email) || (message.kind === 'sms' && !account?.phone)) {
    await tx.update(deliveries).set({ status: 'skipped', reason: '收件人已不满足渠道条件' }).where(scope);
    return null;
  }
  const key = `analytics-campaign:${campaign.id}:${delivery.id}:${delivery.attempts + 1}`;
  const recipient: NotificationRecipient = message.kind === 'webhook'
    ? { type: 'external', channel: 'webhook', address: message.url }
    : account!.recipient;
  const vars = { title: campaign.name, content: '', name: account?.name ?? '', shortUrl };
  let options: NotificationChannelOptions;
  if (message.kind === 'webhook') {
    options = { webhook: { url: message.url, body: {
      campaignId: campaign.id, segmentId: campaign.segmentId, batchIndex: delivery.id,
      deliveryKey: `analytics-campaign:${campaign.id}:${delivery.id}`,
      members: [{ distinctId: delivery.distinctId, identityType: delivery.identityType, userId: delivery.userId, memberId: delivery.memberId }],
    } } };
  } else if (message.kind === 'email') {
    const htmlVars = { name: escapeHtml(vars.name), shortUrl: escapeHtml(shortUrl ?? '') };
    options = { email: { html: renderTemplate(message.content, htmlVars), subject: renderTemplate(message.subject, { name: vars.name, shortUrl: shortUrl ?? '' }) } };
  } else if (message.kind === 'inapp') {
    const textVars = { name: vars.name, shortUrl: shortUrl ?? '' };
    vars.title = renderTemplate(message.title, textVars);
    vars.content = renderTemplate(message.content, textVars);
    options = { inapp: { type: message.type } };
  } else {
    options = { sms: { templateId: message.templateId } };
  }
  const outboxId = await notifyWithin(tx, 'analytics.segment.campaign', {
    recipients: [recipient], vars, tenantId: campaign.tenantId, dedupeKey: key,
    channelPolicy: { only: [message.kind] }, channelOptions: options,
  });
  if (!outboxId) throw new Error('触达通知未登记');
  await tx.update(deliveries).set({ status: 'queued', outboxId, attempts: delivery.attempts + 1, reason: null }).where(scope);
  return outboxId;
}

export async function runCampaignDeliveries(ctx: TaskRunContext) {
  const campaignId = Number(ctx.payload.campaignId);
  const [campaign] = await db.select().from(campaigns).where(and(
    eq(campaigns.id, campaignId), eq(campaigns.activeTaskId, ctx.taskId), exactTenantCondition(campaigns.tenantId, ctx.tenantId),
  ));
  if (!campaign) throw new Error('触达活动与任务已解绑');
  if (!(await hasPermission('analytics:manage'))) throw new Error('触达权限已撤回');
  const message = await loadMessage(campaign);
  const shortUrl = campaign.landingUrl && message.kind !== 'webhook'
    ? (await ensureShortLink({ targetUrl: campaign.landingUrl, bizType: 'campaign', bizRef: String(campaign.id), title: campaign.name, tenantId: campaign.tenantId })).shortUrl
    : undefined;

  let processed = 0;
  let lastId = Number(ctx.checkpoint?.lastId ?? 0);
  await ctx.progress({ total: campaign.totalCount, note: '按确认后的名单提交投递' });
  for (;;) {
    const batch = await ctx.transaction(async (tx) => {
      const rows = await tx.select().from(deliveries).where(and(
        eq(deliveries.campaignId, campaign.id), gt(deliveries.id, lastId), inArray(deliveries.status, ['pending', 'failed']),
      )).orderBy(deliveries.id).limit(50).for('update');
      const outboxIds: number[] = [];
      for (const row of rows) {
        const id = await queueDelivery(tx, campaign, row, message, shortUrl);
        if (id) outboxIds.push(id);
      }
      return { rows, outboxIds };
    });
    if (batch.rows.length === 0) break;
    await mapWithConcurrency(batch.outboxIds, 5, processNotificationOutbox);
    processed += batch.rows.length;
    lastId = batch.rows.at(-1)!.id;
    if ((await ctx.progress({ processed, total: campaign.totalCount, checkpoint: { lastId }, note: '投递已登记，结果可在活动中查看' })).cancelRequested) break;
  }
  return { campaignId, processed };
}

export async function settleCampaignDeliveries(tx: DbExecutor, task: AsyncTaskRow) {
  if (!isAsyncTaskTerminal(task.status)) return;
  const campaignId = Number(task.payload.campaignId);
  if (!Number.isInteger(campaignId) || campaignId < 1) return;
  const [campaign] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(
    eq(campaigns.id, campaignId), eq(campaigns.activeTaskId, task.id), exactTenantCondition(campaigns.tenantId, task.tenantId),
  ));
  if (!campaign) return;
  await reconcileCampaignDeliveries(tx, campaignId);
  const [counts] = await tx.select({
    sent: sql<number>`count(*) filter (where ${deliveries.status} = 'sent')::int`,
    failed: sql<number>`count(*) filter (where ${deliveries.status} = 'failed')::int`,
    outstanding: sql<number>`count(*) filter (where ${deliveries.status} = 'pending')::int`,
  }).from(deliveries).where(eq(deliveries.campaignId, campaignId));
  await tx.update(campaigns).set({
    status: task.status === 'success' && counts.failed === 0 && counts.outstanding === 0 ? 'completed' : 'failed',
    sentCount: counts.sent, failedCount: counts.failed,
    lastError: task.errorMessage?.slice(0, 500) ?? (counts.failed ? `${counts.failed} 名收件人投递失败` : null),
    activeTaskId: null, lastRunAt: new Date(),
  }).where(and(eq(campaigns.id, campaignId), eq(campaigns.activeTaskId, task.id), exactTenantCondition(campaigns.tenantId, task.tenantId)));
}
