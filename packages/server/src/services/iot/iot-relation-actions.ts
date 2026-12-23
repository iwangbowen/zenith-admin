import { and, eq, inArray } from 'drizzle-orm';
import { iotAlarms, iotDevices } from '../../db/schema';
import { hasPermission } from '../../lib/context';
import { exactTenantCondition } from '../../lib/tenant';
import type { RelationAction, ResolveRelationActions } from '../platform/relations/types';

export const findAlarmRelationActions: ResolveRelationActions = async (ids, anchor, access) => {
  const actions = new Map<number, RelationAction>();
  if (await hasPermission('iot:alarm:resolve')) {
    const rows = await access.db
      .select({ id: iotAlarms.id })
      .from(iotAlarms)
      .innerJoin(iotDevices, eq(iotAlarms.deviceId, iotDevices.id))
      .where(
        and(
          inArray(iotAlarms.id, ids),
          exactTenantCondition(iotDevices.tenantId, anchor.tenantId),
          inArray(iotAlarms.status, ['firing', 'acknowledged']),
        ),
      );
    for (const row of rows)
      actions.set(row.id, { label: '处理告警', target: { type: 'iot.alarm', key: String(row.id) } });
  }
  return actions;
};
