/** 事件与订阅匹配、批量落投递行（原 app-webhooks.service.ts）。 */
import { db } from '../../../db';
import { appWebhookSubscriptions, appWebhookDeliveries, cmsOpenAppGrants, oauth2Clients } from '../../../db/schema';
import type { AppWebhookSubscriptionRow } from '../../../db/schema';
import type { DbTransaction, DbExecutor } from '../../../db/types';
import { exactTenantCondition } from '../../../lib/tenant';
import { currentPersistedOtelContext } from '../../../lib/telemetry-context';
import type { OpenPlatformEvent as DurableOpenPlatformEvent } from '../open-events.service';
import { isSensitiveWebhookEvent } from './shared';
import { eq, and, or, inArray, isNull, sql, arrayContained } from 'drizzle-orm';

/**
 * 事件 → 订阅匹配。
 *
 * 应用域事件（带 clientId）定向投递给该应用；站点域事件（cms.*，无 clientId）
 * 广播给「已被授权该站点」的应用 —— 授权表是唯一的可见性来源，未授权应用即便
 * 订阅了事件类型也收不到，避免通过 Webhook 侧信道泄露其他站点的内容变更。
 * 平台域事件（iot.* 等，无 clientId 无站点范围）仅投递给**显式**订阅了该事件
 * 类型、且未绑定 CMS 站点的订阅 —— 不含空列表通配，避免站点通配订阅被平台事件打扰。
 */
export async function findMatchingSubscriptions(
  event: DurableOpenPlatformEvent,
  executor: DbExecutor = db,
): Promise<AppWebhookSubscriptionRow[]> {
  const siteId = event.scope?.siteId;
  if (event.clientId) {
    const [client] = await executor
      .select({ tenantId: oauth2Clients.tenantId })
      .from(oauth2Clients)
      .where(eq(oauth2Clients.clientId, event.clientId))
      .limit(1);
    if (!client) return [];
    if (event.tenantId !== undefined && (client.tenantId ?? null) !== event.tenantId) return [];
    const rows = await executor
      .select()
      .from(appWebhookSubscriptions)
      .where(
        and(
          eq(appWebhookSubscriptions.clientId, event.clientId),
          exactTenantCondition(appWebhookSubscriptions.tenantId, client.tenantId ?? null),
          eq(appWebhookSubscriptions.internal, false),
          eq(appWebhookSubscriptions.status, 'enabled'),
        ),
      );
    return rows.filter((s) => matchesEventType(s, event.type) && matchesSite(s, siteId));
  }
  if (siteId == null) {
    // DB 预过滤（租户+站点+事件显式订阅）收敛扫描面，内存过滤仍为最终判定
    const rows = await executor
      .select()
      .from(appWebhookSubscriptions)
      .where(
        and(
          eq(appWebhookSubscriptions.status, 'enabled'),
          exactTenantCondition(appWebhookSubscriptions.tenantId, event.tenantId ?? null),
          isNull(appWebhookSubscriptions.cmsSiteId),
          arrayContained(appWebhookSubscriptions.events, [event.type]),
        ),
      );
    const validRows = await filterClientTenantScopes(rows, executor);
    // 无 clientId 的平台事件必须携带租户；缺失租户时只允许平台级订阅，
    // 绝不把设备/告警/支付数据广播给任意租户。
    const platformMatches = validRows.filter(
      (s) =>
        (s.tenantId ?? null) === (event.tenantId ?? null) &&
        matchesEventType(s, event.type) &&
        (s.events ?? []).includes(event.type) &&
        s.cmsSiteId == null,
    );
    // 网盘空间域事件：外部应用还必须被治理侧显式授权该空间，未授权空间的文件变更对应用不可见
    const spaceId = event.scope?.spaceId;
    if (spaceId == null || platformMatches.length === 0) return platformMatches;
    const { clientIdsGrantedForSpace } = await import('../../drive/drive-open.service');
    const granted = await clientIdsGrantedForSpace(
      spaceId,
      platformMatches.map((s) => s.clientId).filter((id): id is string => id != null),
      executor,
    );
    return platformMatches.filter((s) => s.clientId != null && granted.has(s.clientId));
  }

  // DB 预过滤：未绑站点或本站点、且事件显式订阅或空列表通配（敏感事件的显式性由内存 matchesEventType 复核）
  const rows = await executor
    .select()
    .from(appWebhookSubscriptions)
    .where(
      and(
        eq(appWebhookSubscriptions.status, 'enabled'),
        or(isNull(appWebhookSubscriptions.cmsSiteId), eq(appWebhookSubscriptions.cmsSiteId, siteId)),
        or(
          eq(sql`cardinality(${appWebhookSubscriptions.events})`, 0),
          arrayContained(appWebhookSubscriptions.events, [event.type]),
        ),
      ),
    );
  const validRows = await filterClientTenantScopes(rows, executor);
  const candidates = validRows.filter((s) => matchesEventType(s, event.type) && matchesSite(s, siteId));
  if (candidates.length === 0) return [];

  // 内部订阅由站点 Webhook 配置托管，不需要开放应用授权；外部应用必须显式授权该站点
  const externalClientIds = [
    ...new Set(
      candidates
        .filter((s): s is AppWebhookSubscriptionRow & { clientId: string } => !s.internal && s.clientId != null)
        .map((s) => s.clientId),
    ),
  ];
  const granted =
    externalClientIds.length > 0
      ? new Set(
          (
            await executor
              .select({ clientId: cmsOpenAppGrants.clientId })
              .from(cmsOpenAppGrants)
              .where(
                and(
                  eq(cmsOpenAppGrants.siteId, siteId),
                  eq(cmsOpenAppGrants.status, 'enabled'),
                  inArray(cmsOpenAppGrants.clientId, externalClientIds),
                ),
              )
          ).map((row) => row.clientId),
        )
      : new Set<string>();
  return candidates.filter((s) => s.internal || (s.clientId != null && granted.has(s.clientId)));
}

export function matchesEventType(sub: AppWebhookSubscriptionRow, type: string): boolean {
  const events = sub.events ?? [];
  if (isSensitiveWebhookEvent(type)) {
    return events.includes(type) && sub.signMode === 'hmacSha256' && Boolean(sub.secretEncrypted);
  }
  return events.length === 0 || events.includes(type);
}

export async function filterClientTenantScopes(
  rows: AppWebhookSubscriptionRow[],
  executor: DbExecutor = db,
): Promise<AppWebhookSubscriptionRow[]> {
  const clientIds = [
    ...new Set(
      rows
        .filter((row): row is AppWebhookSubscriptionRow & { clientId: string } => !row.internal && row.clientId != null)
        .map((row) => row.clientId),
    ),
  ];
  const clients =
    clientIds.length > 0
      ? await executor
          .select({ clientId: oauth2Clients.clientId, tenantId: oauth2Clients.tenantId })
          .from(oauth2Clients)
          .where(inArray(oauth2Clients.clientId, clientIds))
      : [];
  const tenantByClientId = new Map(clients.map((client) => [client.clientId, client.tenantId ?? null]));
  return rows.filter((row) => {
    if (row.internal) return row.clientId == null;
    return (
      row.clientId != null &&
      tenantByClientId.has(row.clientId) &&
      tenantByClientId.get(row.clientId) === (row.tenantId ?? null)
    );
  });
}

export function matchesSite(sub: AppWebhookSubscriptionRow, siteId: number | undefined): boolean {
  if (sub.cmsSiteId == null) return true;
  return sub.cmsSiteId === siteId;
}

/** Persist downstream intents in the same transaction as the consumer receipt. */
export async function prepareAppWebhookDeliveriesWithin(
  tx: DbTransaction,
  event: DurableOpenPlatformEvent,
): Promise<number[]> {
  const subscriptions = await findMatchingSubscriptions(event, tx);
  const { type, eventId, clientId, occurredAt, scope, data } = event;
  const publicEvent = { type, eventId, clientId, occurredAt, scope, data };
  if (!subscriptions.length) return [];
  const ids: number[] = [];
  for (let offset = 0; offset < subscriptions.length; offset += 250) {
    const rows = await tx
      .insert(appWebhookDeliveries)
      .values(
        subscriptions.slice(offset, offset + 250).map((sub) => ({
          subscriptionId: sub.id,
          clientId: sub.clientId,
          tenantId: sub.tenantId ?? null,
          eventType: event.type,
          eventId: event.eventId,
          payload: publicEvent,
          status: 'pending' as const,
          ...currentPersistedOtelContext(),
        })),
      )
      .onConflictDoNothing({ target: [appWebhookDeliveries.subscriptionId, appWebhookDeliveries.eventId] })
      .returning({ id: appWebhookDeliveries.id });
    ids.push(...rows.map((row) => row.id));
  }
  return ids;
}
