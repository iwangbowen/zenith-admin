/**
 * 签到设置服务：单例配置（签到补签 / 补签消耗积分 / 补签可补天数）。
 * 按租户 get-or-create，保证每个租户始终存在一份设置。
 */
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db';
import { checkinSettings } from '../../db/schema';
import type { CheckinSettingsRow } from '../../db/schema';
import { currentUserOrNull } from '../../lib/context';
import { requireRow } from '../../lib/db-assert';
import { formatDateTime } from '../../lib/datetime';
import { currentMemberOrNull } from '../../lib/member-context';
import { exactTenantCondition, getCreateTenantId } from '../../lib/tenant';

function currentSettingsTenantId(): number | null {
  const user = currentUserOrNull();
  if (user) return getCreateTenantId(user);
  const member = currentMemberOrNull();
  if (member) return member.tenantId ?? null;
  return null;
}

function mapSettings(row: CheckinSettingsRow) {
  return {
    makeupEnabled: row.makeupEnabled,
    makeupCostPoints: row.makeupCostPoints,
    makeupMaxDays: row.makeupMaxDays,
    updatedAt: formatDateTime(row.updatedAt),
  };
}

async function findSettingsRow(tenantId: number | null): Promise<CheckinSettingsRow | undefined> {
  const [row] = await db
    .select()
    .from(checkinSettings)
    .where(exactTenantCondition(checkinSettings.tenantId, tenantId))
    .orderBy(asc(checkinSettings.id))
    .limit(1);
  return row;
}

export async function getCheckinSettingsRow(tenantIdOverride?: number | null): Promise<CheckinSettingsRow> {
  const tenantId = tenantIdOverride === undefined ? currentSettingsTenantId() : tenantIdOverride;
  const existing = await findSettingsRow(tenantId);
  if (existing) return existing;
  const [created] = await db.insert(checkinSettings).values({ tenantId }).onConflictDoNothing().returning();
  if (created) return created;
  return requireRow(await findSettingsRow(tenantId), '签到设置初始化失败');
}

export async function getCheckinSettings() {
  return mapSettings(await getCheckinSettingsRow());
}

export async function getCheckinSettingsBeforeAudit() {
  return getCheckinSettings();
}

export async function updateCheckinSettings(data: {
  makeupEnabled?: boolean;
  makeupCostPoints?: number;
  makeupMaxDays?: number;
}) {
  const current = await getCheckinSettingsRow();
  const patch: Record<string, unknown> = {};
  if (data.makeupEnabled !== undefined) patch.makeupEnabled = data.makeupEnabled;
  if (data.makeupCostPoints !== undefined) patch.makeupCostPoints = data.makeupCostPoints;
  if (data.makeupMaxDays !== undefined) patch.makeupMaxDays = data.makeupMaxDays;
  const [row] = await db
    .update(checkinSettings)
    .set(patch)
    .where(and(eq(checkinSettings.id, current.id), exactTenantCondition(checkinSettings.tenantId, current.tenantId)))
    .returning();
  return mapSettings(requireRow(row, '签到设置不存在'));
}
