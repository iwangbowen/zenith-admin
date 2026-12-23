import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import {
  SEED_IOT_PRODUCTS,
  SEED_IOT_DEVICES,
  SEED_IOT_PRODUCT_PROPERTIES,
  SEED_IOT_PRODUCT_SERVICES,
  SEED_IOT_PRODUCT_EVENTS,
  SEED_IOT_DEVICE_GROUPS,
  SEED_IOT_ALARM_RULES,
  SEED_IOT_ALARMS,
  SEED_IOT_DEVICE_EVENTS,
  SEED_IOT_AUTOMATIONS,
  SEED_IOT_FORWARD_RULES,
  SEED_IOT_DEVICE_LOGS,
  SEED_IOT_SCHEDULES,
  SEED_IOT_SCHEDULE_RUNS,
  SEED_IOT_MAINTENANCE_WINDOWS,
  SEED_IOT_WHITELIST,
} from '@zenith/shared/seed';
import {
  iotProducts,
  iotDevices,
  iotTelemetry,
  iotProductProperties,
  iotProductServices,
  iotProductEvents,
  iotDeviceGroups,
  iotDeviceGroupMembers,
  iotAlarmRules,
  iotAlarms,
  iotAutomations,
  iotDeviceEvents,
  iotDeviceState,
  iotForwardRules,
  iotDeviceLogs,
  iotSchedules,
  iotScheduleRuns,
  iotMaintenanceWindows,
  iotDeviceWhitelist,
} from '../schema';
import type { SeedContext } from './context';

export async function seedIot(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── IoT 设备管理 ────────────────────────────────────────────────────────────
  await db
    .insert(iotProducts)
    .overridingSystemValue()
    .values(
      SEED_IOT_PRODUCTS.map(({ id, name, description, validationMode, status }) => ({
        id,
        name,
        description,
        validationMode,
        status,
      })),
    )
    .onConflictDoNothing({ target: iotProducts.id });
  await db.execute(sql`SELECT setval('iot_products_id_seq', GREATEST((SELECT MAX(id) FROM iot_products), 1))`);

  await db
    .insert(iotProductProperties)
    .overridingSystemValue()
    .values(
      SEED_IOT_PRODUCT_PROPERTIES.map(
        ({
          id,
          productId,
          identifier,
          name,
          dataType,
          accessMode,
          unit,
          minValue,
          maxValue,
          enumOptions,
          featured,
          anomalyEnabled,
          sort,
          description,
        }) => ({
          id,
          productId,
          identifier,
          name,
          dataType,
          accessMode,
          unit,
          minValue,
          maxValue,
          enumOptions,
          featured,
          anomalyEnabled,
          sort,
          description,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotProductProperties.id });
  await db.execute(
    sql`SELECT setval('iot_product_properties_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_properties), 1))`,
  );

  await db
    .insert(iotProductServices)
    .overridingSystemValue()
    .values(
      SEED_IOT_PRODUCT_SERVICES.map(({ id, productId, identifier, name, params, danger, sort, description }) => ({
        id,
        productId,
        identifier,
        name,
        params,
        danger,
        sort,
        description,
      })),
    )
    .onConflictDoNothing({ target: iotProductServices.id });
  await db.execute(
    sql`SELECT setval('iot_product_services_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_services), 1))`,
  );

  await db
    .insert(iotProductEvents)
    .overridingSystemValue()
    .values(
      SEED_IOT_PRODUCT_EVENTS.map(({ id, productId, identifier, name, level, params, sort, description }) => ({
        id,
        productId,
        identifier,
        name,
        level,
        params,
        sort,
        description,
      })),
    )
    .onConflictDoNothing({ target: iotProductEvents.id });
  await db.execute(
    sql`SELECT setval('iot_product_events_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_events), 1))`,
  );

  const insertedIotDevices = await db
    .insert(iotDevices)
    .overridingSystemValue()
    .values(
      SEED_IOT_DEVICES.map(
        ({
          id,
          sn,
          secret,
          productId,
          name,
          status,
          nodeType,
          gatewayId,
          latitude,
          longitude,
          address,
          firmwareVersion,
          activatedAt,
          lastSeenAt,
          remark,
        }) => ({
          id,
          sn,
          secret,
          productId,
          name,
          status,
          nodeType,
          gatewayId,
          latitude,
          longitude,
          address,
          firmwareVersion,
          activatedAt: activatedAt ? new Date(activatedAt) : null,
          lastSeenAt: lastSeenAt ? new Date(lastSeenAt) : null,
          remark,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotDevices.id })
    .returning({ id: iotDevices.id });
  await db.execute(sql`SELECT setval('iot_devices_id_seq', GREATEST((SELECT MAX(id) FROM iot_devices), 1))`);

  // 设备影子：reported 快照与初始离线标记（已存在的不覆盖）
  await db
    .insert(iotDeviceState)
    .values(
      SEED_IOT_DEVICES.map((d) => ({
        deviceId: d.id,
        reported: d.reported ?? {},
        reportedAt: d.lastSeenAt ? new Date(d.lastSeenAt) : null,
        desired: d.desired ?? {},
        online: false,
      })),
    )
    .onConflictDoNothing({ target: iotDeviceState.deviceId });

  // 设备分组与成员
  await db
    .insert(iotDeviceGroups)
    .overridingSystemValue()
    .values(SEED_IOT_DEVICE_GROUPS.map(({ id, name, description }) => ({ id, name, description })))
    .onConflictDoNothing({ target: iotDeviceGroups.id });
  await db.execute(
    sql`SELECT setval('iot_device_groups_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_groups), 1))`,
  );
  await db
    .insert(iotDeviceGroupMembers)
    .values(SEED_IOT_DEVICE_GROUPS.flatMap((g) => (g.deviceIds ?? []).map((deviceId) => ({ groupId: g.id, deviceId }))))
    .onConflictDoNothing();

  // 告警规则与演示告警记录
  await db
    .insert(iotAlarmRules)
    .overridingSystemValue()
    .values(
      SEED_IOT_ALARM_RULES.map(
        ({
          id,
          name,
          productId,
          deviceId,
          ruleType,
          propertyIdentifier,
          operator,
          threshold,
          consecutiveCount,
          offlineMinutes,
          eventIdentifier,
          level,
          notifyUserIds,
          escalateAfterMinutes,
          escalateUserIds,
          status,
        }) => ({
          id,
          name,
          productId,
          deviceId,
          ruleType,
          propertyIdentifier,
          operator,
          threshold,
          consecutiveCount,
          offlineMinutes,
          eventIdentifier,
          level,
          notifyUserIds,
          escalateAfterMinutes,
          escalateUserIds,
          status,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotAlarmRules.id });
  await db.execute(sql`SELECT setval('iot_alarm_rules_id_seq', GREATEST((SELECT MAX(id) FROM iot_alarm_rules), 1))`);

  await db
    .insert(iotAlarms)
    .overridingSystemValue()
    .values(
      SEED_IOT_ALARMS.map(
        ({
          id,
          ruleId,
          ruleName,
          deviceId,
          ruleType,
          level,
          status,
          message,
          context,
          firedAt,
          acknowledgedAt,
          acknowledgedBy,
          escalatedAt,
          resolvedAt,
          resolvedBy,
          resolveNote,
        }) => ({
          id,
          ruleId,
          ruleName,
          deviceId,
          ruleType,
          level,
          status,
          message,
          context,
          firedAt: new Date(firedAt),
          acknowledgedAt: acknowledgedAt ? new Date(acknowledgedAt) : null,
          acknowledgedBy: acknowledgedBy ?? null,
          escalatedAt: escalatedAt ? new Date(escalatedAt) : null,
          resolvedAt: resolvedAt ? new Date(resolvedAt) : null,
          resolvedBy: resolvedBy ?? null,
          resolveNote: resolveNote ?? null,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotAlarms.id });
  await db.execute(sql`SELECT setval('iot_alarms_id_seq', GREATEST((SELECT MAX(id) FROM iot_alarms), 1))`);

  await db
    .insert(iotDeviceEvents)
    .overridingSystemValue()
    .values(
      SEED_IOT_DEVICE_EVENTS.map(({ id, deviceId, kind, identifier, name, level, payload, reportedAt }) => ({
        id,
        deviceId,
        kind,
        identifier,
        name,
        level,
        payload,
        reportedAt: new Date(reportedAt),
      })),
    )
    .onConflictDoNothing({ target: iotDeviceEvents.id });
  await db.execute(
    sql`SELECT setval('iot_device_events_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_events), 1))`,
  );

  // 首次 seed 时为 1 号演示设备生成近 24 小时遥测曲线（半小时一点，温度日周期 + 湿度反相）
  if (insertedIotDevices.some((d) => d.id === 1)) {
    const now = Date.now();
    const points = Array.from({ length: 48 }, (_, i) => {
      const reportedAt = new Date(now - (47 - i) * 30 * 60 * 1000);
      const hour = reportedAt.getHours() + reportedAt.getMinutes() / 60;
      const phase = Math.sin(((hour - 14) / 24) * Math.PI * 2);
      return {
        deviceId: 1,
        metrics: {
          temperature: Math.round((24 + phase * 3 + (Math.random() - 0.5)) * 10) / 10,
          humidity: Math.round(50 - phase * 8 + (Math.random() - 0.5) * 4),
        },
        reportedAt,
      };
    });
    // 遥测明细是日分区表：迁移只预建迁移当日前后的分区，seed 与迁移间隔较久时需先补齐
    const { ensureIotTelemetryPartitionsFor } = await import('../../services/iot/iot-partitions.service');
    await ensureIotTelemetryPartitionsFor(points.map((p) => p.reportedAt));
    await db.insert(iotTelemetry).values(points);
  }
  // 场景联动（演示：高温通知管理员）
  await db
    .insert(iotAutomations)
    .overridingSystemValue()
    .values(
      SEED_IOT_AUTOMATIONS.map(
        ({
          id,
          name,
          productId,
          deviceId,
          triggerType,
          propertyIdentifier,
          operator,
          threshold,
          eventIdentifier,
          decisionRuleKey,
          cooldownSeconds,
          actions,
          status,
        }) => ({
          id,
          name,
          productId,
          deviceId,
          triggerType,
          propertyIdentifier,
          operator,
          threshold,
          eventIdentifier,
          decisionRuleKey,
          cooldownSeconds,
          actions,
          status,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotAutomations.id });
  await db.execute(sql`SELECT setval('iot_automations_id_seq', GREATEST((SELECT MAX(id) FROM iot_automations), 1))`);

  // 数据流转（演示规则默认禁用：示例目的地不可达）
  await db
    .insert(iotForwardRules)
    .overridingSystemValue()
    .values(
      SEED_IOT_FORWARD_RULES.map(({ id, name, source, productId, groupId, url, hasSecret, headers, status }) => ({
        id,
        name,
        source,
        productId,
        groupId,
        url,
        secret: hasSecret ? 'demo-forward-secret-0001' : null,
        headers,
        status,
      })),
    )
    .onConflictDoNothing({ target: iotForwardRules.id });
  await db.execute(
    sql`SELECT setval('iot_forward_rules_id_seq', GREATEST((SELECT MAX(id) FROM iot_forward_rules), 1))`,
  );

  // 设备运行日志（演示数据）
  await db
    .insert(iotDeviceLogs)
    .overridingSystemValue()
    .values(
      SEED_IOT_DEVICE_LOGS.map(({ id, deviceId, level, tag, content, reportedAt }) => ({
        id,
        deviceId,
        level,
        tag,
        content,
        reportedAt: new Date(reportedAt),
      })),
    )
    .onConflictDoNothing({ target: iotDeviceLogs.id });
  await db.execute(sql`SELECT setval('iot_device_logs_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_logs), 1))`);

  // 设备计划任务（演示）
  await db
    .insert(iotSchedules)
    .overridingSystemValue()
    .values(
      SEED_IOT_SCHEDULES.map(
        ({
          id,
          name,
          scheduleType,
          cronExpression,
          runAt,
          productId,
          groupId,
          deviceId,
          actionType,
          service,
          params,
          desired,
          status,
        }) => ({
          id,
          name,
          scheduleType,
          cronExpression,
          runAt: runAt ? new Date(runAt) : null,
          productId,
          groupId,
          deviceId,
          actionType,
          service,
          params,
          desired,
          status,
        }),
      ),
    )
    .onConflictDoNothing({ target: iotSchedules.id });
  await db.execute(sql`SELECT setval('iot_schedules_id_seq', GREATEST((SELECT MAX(id) FROM iot_schedules), 1))`);

  await db
    .insert(iotScheduleRuns)
    .overridingSystemValue()
    .values(
      SEED_IOT_SCHEDULE_RUNS.map(
        ({ id, scheduleId, scheduleName, deviceCount, successCount, failedCount, errors, createdAt }) => ({
          id,
          scheduleId,
          scheduleName,
          deviceCount,
          successCount,
          failedCount,
          errors,
          createdAt: new Date(createdAt),
        }),
      ),
    )
    .onConflictDoNothing({ target: iotScheduleRuns.id });
  await db.execute(
    sql`SELECT setval('iot_schedule_runs_id_seq', GREATEST((SELECT MAX(id) FROM iot_schedule_runs), 1))`,
  );

  // 维护窗口（演示）
  await db
    .insert(iotMaintenanceWindows)
    .overridingSystemValue()
    .values(
      SEED_IOT_MAINTENANCE_WINDOWS.map(({ id, name, productId, groupId, deviceId, startAt, endAt, reason }) => ({
        id,
        name,
        productId,
        groupId,
        deviceId,
        startAt: new Date(startAt),
        endAt: new Date(endAt),
        reason,
      })),
    )
    .onConflictDoNothing({ target: iotMaintenanceWindows.id });
  await db.execute(
    sql`SELECT setval('iot_maintenance_windows_id_seq', GREATEST((SELECT MAX(id) FROM iot_maintenance_windows), 1))`,
  );

  // 动态注册白名单（演示）
  await db
    .insert(iotDeviceWhitelist)
    .overridingSystemValue()
    .values(SEED_IOT_WHITELIST.map(({ id, productId, sn, used, remark }) => ({ id, productId, sn, used, remark })))
    .onConflictDoNothing({ target: iotDeviceWhitelist.id });
  await db.execute(
    sql`SELECT setval('iot_device_whitelist_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_whitelist), 1))`,
  );

  logger.info('  ✔ IoT products/devices/model/alarms seeded (onConflictDoNothing)');
}
