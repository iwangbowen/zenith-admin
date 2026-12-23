import { tags, dataMaskPolicies, monitorAlertRules, clientApps } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_TAGS, SEED_DATA_MASK_POLICIES, SEED_MONITOR_ALERT_RULES, SEED_CLIENT_APPS } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedSystemConfigs(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ── 标签 ────────────────────────────────────────────────────────────────────
  await db
    .insert(tags)
    .values(
      SEED_TAGS.map(({ name, color, groupName, description, status, sortOrder }) => ({
        name,
        color,
        groupName,
        description,
        status,
        sortOrder,
      })),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Tags seeded (onConflictDoNothing)');

  // ── 数据脱敏策略（敏感字段由契约声明，这里只种覆盖记录）──────────────────────
  await db
    .insert(dataMaskPolicies)
    .values(
      SEED_DATA_MASK_POLICIES.map(({ entity, field, maskType, customRule, exemptPermissions, enabled, remark }) => ({
        entity,
        field,
        maskType,
        customRule,
        exemptPermissions,
        enabled,
        remark,
      })),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Data mask policies seeded (onConflictDoNothing)');

  // ── 监控告警规则 ──────────────────────────────────────────────────────────────
  await db
    .insert(monitorAlertRules)
    .overridingSystemValue()
    .values(
      SEED_MONITOR_ALERT_RULES.map(
        ({
          id,
          name,
          metric,
          operator,
          threshold,
          durationMinutes,
          level,
          channels,
          recipientUserIds,
          recipientEmails,
          silenceMinutes,
          enabled,
        }) => ({
          id,
          name,
          metric,
          operator,
          threshold,
          durationMinutes,
          level,
          channels,
          recipientUserIds,
          recipientEmails,
          silenceMinutes,
          enabled,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('monitor_alert_rules_id_seq', GREATEST((SELECT MAX(id) FROM monitor_alert_rules), 1))`,
  );
  logger.info('  ✔ Monitor alert rules seeded (onConflictDoNothing)');

  // ── 客户端应用（在线升级；桌面端/移动端是产品自带客户端形态，预置应用记录，
  //    版本与制品由管理员真实发布产生，不种 demo 数据）──────────────────────────
  await db
    .insert(clientApps)
    .overridingSystemValue()
    .values(
      SEED_CLIENT_APPS.map(({ id, appKey, name, description, status }) => ({ id, appKey, name, description, status })),
    )
    .onConflictDoNothing({ target: clientApps.id });
  await db.execute(sql`SELECT setval('client_apps_id_seq', GREATEST((SELECT MAX(id) FROM client_apps), 1))`);
  logger.info('  ✔ Client apps seeded (onConflictDoNothing)');
}
