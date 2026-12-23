import { anchorIdsWhere, numericAnchorResolver } from '../platform/relations/anchor-batch';
import { desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { entityRelationRecordFilters, type EntityRelationPage } from '@zenith/shared/platform';
import { relationFilterWhere } from '../platform/relations/filters';
import { formatDateTime } from '../../lib/datetime';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { exactTenantCondition, tenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { iotAlarms, iotDevices } from '../../db/schema';
import type {
  EntityAnchorResolver,
  RelationAccessContext,
  RelationProvider,
  VisibleEntityAnchor,
} from '../platform/relations/types';
import { decodeRelationCursor } from '../platform/relations/cursor';
import { relationPage as page } from '../platform/relations/page';
import { relationSummaryQuery } from '../platform/relations/summary-query';

const emptyPage = (): EntityRelationPage => ({ items: [], nextCursor: null, hasMore: false });
function parseId(key: string): number | null {
  const id = Number(key);
  return /^[1-9]\d*$/.test(key) && Number.isSafeInteger(id) && id <= 2_147_483_647 ? id : null;
}

async function resolveIotDevices(ids: number[], access: RelationAccessContext): Promise<VisibleEntityAnchor[]> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('iot:device:list'))) return [];
    const rows = await access.db
      .select({ id: iotDevices.id, name: iotDevices.name, sn: iotDevices.sn, tenantId: iotDevices.tenantId })
      .from(iotDevices)
      .where(buildWhere(anchorIdsWhere(iotDevices.id, ids), tenantCondition(iotDevices, access.user)))
      .limit(ids.length);
    return rows.map((row): VisibleEntityAnchor => ({
      ref: { type: 'iot.device', key: String(row.id) },
      title: row.name || row.sn,
      tenantId: row.tenantId,
    }));
  });
}

async function resolveIotAlarms(ids: number[], access: RelationAccessContext): Promise<VisibleEntityAnchor[]> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('iot:alarm:list'))) return [];
    // Alarms have no tenant column; the owning device is their tenant boundary.
    const rows = await access.db
      .select({ id: iotAlarms.id, title: iotAlarms.ruleName, deviceId: iotDevices.id, tenantId: iotDevices.tenantId })
      .from(iotAlarms)
      .innerJoin(iotDevices, eq(iotAlarms.deviceId, iotDevices.id))
      .where(buildWhere(anchorIdsWhere(iotAlarms.id, ids), tenantCondition(iotDevices, access.user)))
      .limit(ids.length);
    return rows.map((row): VisibleEntityAnchor => ({
      ref: { type: 'iot.alarm', key: String(row.id) },
      title: row.title,
      tenantId: row.tenantId,
      metadata: { deviceId: row.deviceId },
    }));
  });
}

function deviceAlarmsWhere(anchor: VisibleEntityAnchor, access: RelationAccessContext) {
  return buildWhere(
    eq(iotAlarms.deviceId, Number(anchor.ref.key)),
    exactTenantCondition(iotDevices.tenantId, anchor.tenantId),
    tenantCondition(iotDevices, access.user),
  );
}
const alarmAttention = () => inArray(iotAlarms.status, ['firing', 'acknowledged']);

export const iotDeviceAlarmsProvider: RelationProvider = {
  sourceType: 'iot.device',
  key: 'iot.device.alarms',
  permissions: ['iot:alarm:list'],
  descriptor: {
    key: 'iot.device.alarms',
    labelKey: 'relation.iot.device.alarms',
    targetTypes: ['iot.alarm'],
    filters: entityRelationRecordFilters('iot.alarm', true),
    kind: 'direct',
    cardinality: 'many',
    capabilities: { view: true, open: true },
  },
  async list(anchor, { cursor, limit, access, filters }) {
    return runWithCurrentUser(access.user, async () => {
      if (!(await hasPermission('iot:alarm:list'))) return emptyPage();
      const deviceId = parseId(anchor.ref.key);
      if (deviceId == null) return emptyPage();
      const beforeId = decodeRelationCursor(cursor);
      const rows = await access.db
        .select({
          id: iotAlarms.id,
          name: iotAlarms.ruleName,
          ruleType: iotAlarms.ruleType,
          message: iotAlarms.message,
          status: iotAlarms.status,
          attention: sql<boolean>`${alarmAttention()}`,
          firedAt: iotAlarms.firedAt,
        })
        .from(iotAlarms)
        .innerJoin(iotDevices, eq(iotAlarms.deviceId, iotDevices.id))
        .where(
          buildWhere(
            deviceAlarmsWhere(anchor, access),
            relationFilterWhere(filters, {
              keyword: [iotAlarms.ruleName, iotAlarms.message],
              status: iotAlarms.status,
              occurredAt: iotAlarms.firedAt,
              attention: alarmAttention(),
            }),
            beforeId ? lt(iotAlarms.id, beforeId) : undefined,
          ),
        )
        .orderBy(desc(iotAlarms.id))
        .limit(limit + 1);
      return page(rows, limit, (row) => ({
        ref: { type: 'iot.alarm', key: String(row.id) },
        relationKey: 'iot.device.alarms',
        title: row.name,
        subtitle: row.ruleType,
        description: row.message.slice(0, 500),
        status: row.status,
        attention: row.attention,
        occurredAt: formatDateTime(row.firedAt),
        capabilities: { view: true, open: true },
      }));
    });
  },
  summaryQuery(anchor, { access }) {
    const visible = deviceAlarmsWhere(anchor, access);
    return relationSummaryQuery(
      access.db
        .select({ id: iotAlarms.id })
        .from(iotAlarms)
        .innerJoin(iotDevices, eq(iotAlarms.deviceId, iotDevices.id))
        .where(visible),
      access.db
        .select({ id: iotAlarms.id })
        .from(iotAlarms)
        .innerJoin(iotDevices, eq(iotAlarms.deviceId, iotDevices.id))
        .where(buildWhere(visible, alarmAttention())),
    );
  },
};

export const iotAlarmDeviceProvider: RelationProvider = {
  sourceType: 'iot.alarm',
  key: 'iot.alarm.device',
  permissions: ['iot:device:list'],
  descriptor: {
    key: 'iot.alarm.device',
    labelKey: 'relation.iot.alarm.device',
    targetTypes: ['iot.device'],
    filters: entityRelationRecordFilters('iot.device'),
    kind: 'direct',
    cardinality: 'one',
    capabilities: { view: true, open: true },
  },
  async list(anchor, { cursor, limit, access, filters }) {
    return runWithCurrentUser(access.user, async () => {
      if (!(await hasPermission('iot:device:list'))) return emptyPage();
      const deviceId = anchor.metadata?.deviceId;
      if (typeof deviceId !== 'number') return emptyPage();
      const beforeId = decodeRelationCursor(cursor);
      const rows = await access.db
        .select({
          id: iotDevices.id,
          name: iotDevices.name,
          sn: iotDevices.sn,
          status: iotDevices.status,
          createdAt: iotDevices.createdAt,
        })
        .from(iotDevices)
        .where(
          buildWhere(
            eq(iotDevices.id, deviceId),
            exactTenantCondition(iotDevices.tenantId, anchor.tenantId),
            tenantCondition(iotDevices, access.user),
            relationFilterWhere(filters, {
              keyword: [iotDevices.name, iotDevices.sn],
              status: iotDevices.status,
              occurredAt: iotDevices.createdAt,
            }),
            beforeId ? lt(iotDevices.id, beforeId) : undefined,
          ),
        )
        .orderBy(desc(iotDevices.id))
        .limit(limit + 1);
      return page(rows, limit, (row) => ({
        ref: { type: 'iot.device', key: String(row.id) },
        relationKey: 'iot.alarm.device',
        title: row.name || row.sn,
        subtitle: row.sn,
        status: row.status,
        occurredAt: formatDateTime(row.createdAt),
        capabilities: { view: true, open: true },
      }));
    });
  },
};

export const iotAnchorResolvers: readonly EntityAnchorResolver[] = [
  numericAnchorResolver('iot.device', resolveIotDevices),
  numericAnchorResolver('iot.alarm', resolveIotAlarms),
];
export const iotRelationProviders: readonly RelationProvider[] = [iotDeviceAlarmsProvider, iotAlarmDeviceProvider];
