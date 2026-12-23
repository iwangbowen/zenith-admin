/** Webhook 订阅 CRUD（原 app-webhooks.service.ts）。 */
import { config } from '../../../config';
import { db } from '../../../db';
import { appWebhookSubscriptions } from '../../../db/schema';
import { requireRow } from '../../../lib/db-assert';
import { encryptField } from '../../../lib/encryption';
import { listOrderBy } from '../../../lib/list-order';
import { listRows } from '../../../lib/list-query';
import { assertSafeOutboundUrl } from '../../../lib/outbound-url';
import { buildWhere, keywordCondition } from '../../../lib/where-helpers';
import {
  currentTenantId,
  assertSubscriptionPolicy,
  assertDomainEvents,
  externalSubscriptionScope,
  generateWebhookSecret,
  restoreMaskedHeaders,
  mapSubscription,
  ensureAppExists,
  loadExternalSubscriptionRow,
} from './shared';
import type { AppWebhookDomain } from './shared';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  appWebhookContract,
  OPEN_WEBHOOK_EVENTS,
  OPEN_WEBHOOK_EVENT_LABELS,
  PAYMENT_WEBHOOK_EVENTS,
} from '@zenith/shared/open-platform';
import type { CreateAppWebhookInput, UpdateAppWebhookInput } from '@zenith/shared/open-platform';
import { eq, and, desc } from 'drizzle-orm';

/** 可订阅的事件类型元数据（供订阅界面选择） */
export function listWebhookEvents(domain: AppWebhookDomain = 'all') {
  const events = domain === 'payment' ? PAYMENT_WEBHOOK_EVENTS : OPEN_WEBHOOK_EVENTS;
  return events.map((code) => ({ code, label: OPEN_WEBHOOK_EVENT_LABELS[code] ?? code }));
}

// ─── 订阅 CRUD ────────────────────────────────────────────────────────────────

export async function listSubscriptions(
  opts: QueryOutputOf<typeof appWebhookContract.list>,
  domain: AppWebhookDomain = 'all',
) {
  const { page, pageSize, clientId, status, keyword } = opts;
  const tenantId = currentTenantId();
  const where = buildWhere(
    externalSubscriptionScope(tenantId, domain),
    clientId ? eq(appWebhookSubscriptions.clientId, clientId) : undefined,
    status ? eq(appWebhookSubscriptions.status, status) : undefined,
    keywordCondition(keyword, [appWebhookSubscriptions.name, appWebhookSubscriptions.url], 'ilike'),
  );
  return listRows({
    page: page,
    pageSize: pageSize,
    table: appWebhookSubscriptions,
    where,
    orderBy: listOrderBy(opts.sortBy ? appWebhookSubscriptions[opts.sortBy] : undefined, opts.sortOrder, [
      desc(appWebhookSubscriptions.createdAt),
    ]),
    map: mapSubscription,
  });
}

export async function getSubscription(id: number, domain: AppWebhookDomain = 'all') {
  return mapSubscription(await loadExternalSubscriptionRow(id, currentTenantId(), domain));
}

/**
 * 创建 / 更新订阅时即时校验回调地址。
 *
 * 不校验的话，内网地址在保存时一路绿灯，直到第一次投递才被 SSRF 防护拒绝——
 * 用户要翻投递日志才知道地址根本不可用。这里提前把同一套规则跑一遍，把错误
 * 反馈到表单上。开发环境可通过 OPEN_WEBHOOK_ALLOWED_HOSTS 放行本地回调地址，
 * 否则本地根本无法端到端验证投递链路。
 */
export async function assertWebhookUrlReachable(rawUrl: string): Promise<void> {
  await assertSafeOutboundUrl(rawUrl, config.openPlatform.webhookAllowedHosts);
}

export async function createSubscription(input: CreateAppWebhookInput, domain: AppWebhookDomain = 'all') {
  const tenantId = currentTenantId();
  await ensureAppExists(input.clientId, tenantId);
  await assertWebhookUrlReachable(input.url.trim());
  const signMode = input.signMode ?? 'hmacSha256';
  const events = input.events ?? [];
  assertDomainEvents(events, domain);
  let secretRaw = '';
  let secretEncrypted: string | null = null;
  if (signMode === 'hmacSha256') {
    secretRaw = generateWebhookSecret();
    secretEncrypted = encryptField(secretRaw);
  }
  assertSubscriptionPolicy({
    events,
    signMode,
    hasSecret: Boolean(secretEncrypted),
    headers: input.headers,
  });
  const [row] = await db
    .insert(appWebhookSubscriptions)
    .values({
      clientId: input.clientId,
      name: input.name.trim(),
      url: input.url.trim(),
      secretEncrypted,
      signMode,
      events,
      headers: input.headers ?? null,
      status: input.status ?? 'enabled',
      tenantId,
    })
    .returning();
  return { ...mapSubscription(row), secret: secretRaw };
}

export async function updateSubscription(id: number, input: UpdateAppWebhookInput, domain: AppWebhookDomain = 'all') {
  const existing = await loadExternalSubscriptionRow(id, currentTenantId(), domain);
  if (input.url !== undefined) await assertWebhookUrlReachable(input.url.trim());
  const signMode = input.signMode ?? existing.signMode;
  const events = input.events ?? existing.events;
  assertDomainEvents(events, domain);
  // 前端编辑会把掩码后的敏感头值原样回传：掩码表示保持库内原值，真实新值则替换；删掉的键即删除
  const headers = input.headers ? restoreMaskedHeaders(input.headers, existing.headers ?? null) : existing.headers;
  const hasSecret = signMode === 'hmacSha256' && Boolean(existing.secretEncrypted);
  assertSubscriptionPolicy({ events, signMode, hasSecret, headers });
  const [row] = await db
    .update(appWebhookSubscriptions)
    .set({
      name: input.name?.trim(),
      url: input.url?.trim(),
      signMode: input.signMode,
      ...(input.signMode === 'none' ? { secretEncrypted: null } : {}),
      events: input.events,
      headers,
      status: input.status,
      ...(input.status === 'enabled' ? { autoDisabledAt: null } : {}),
    })
    .where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(existing.tenantId ?? null, domain)))
    .returning();
  requireRow(row, 'Webhook 订阅状态已变化，请刷新后重试', 409);
  return mapSubscription(row);
}

export async function regenerateSubscriptionSecret(id: number, domain: AppWebhookDomain = 'all') {
  const row = await loadExternalSubscriptionRow(id, currentTenantId(), domain);
  const secretRaw = generateWebhookSecret();
  await db
    .update(appWebhookSubscriptions)
    .set({
      secretEncrypted: encryptField(secretRaw),
      signMode: 'hmacSha256',
    })
    .where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(row.tenantId ?? null, domain)));
  return { id, secret: secretRaw };
}

export async function deleteSubscription(id: number, domain: AppWebhookDomain = 'all') {
  const row = await loadExternalSubscriptionRow(id, currentTenantId(), domain);
  const result = await db
    .delete(appWebhookSubscriptions)
    .where(and(eq(appWebhookSubscriptions.id, id), externalSubscriptionScope(row.tenantId ?? null, domain)))
    .returning();
  requireRow(result[0], 'Webhook 订阅不存在');
}
