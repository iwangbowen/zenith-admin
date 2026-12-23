import type { NotificationOverrideLookup } from '@zenith/shared/messaging';
import { db } from '../../db';
import { notificationEventOverrides } from '../../db/schema';
import { inheritedTenantCondition } from '../../lib/tenant';

export async function loadNotificationOverrides(tenantId: number | null): Promise<NotificationOverrideLookup> {
  const rows = await db
    .select()
    .from(notificationEventOverrides)
    .where(inheritedTenantCondition(notificationEventOverrides.tenantId, tenantId));
  const overrides = new Map(rows.map((row) => [`${row.tenantId}|${row.eventKey}|${row.channel}`, row]));
  return (scope, key, channel) => overrides.get(`${scope}|${key}|${channel}`);
}
