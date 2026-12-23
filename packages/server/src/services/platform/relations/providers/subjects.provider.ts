import { and, desc, eq, exists, gte, inArray, lt, or, sql } from 'drizzle-orm';
import {
  entityRelationRecordFilters,
  type CanonicalEntityType,
  type EntityRelationItem,
} from '@zenith/shared/platform';
import {
  operationLogs,
  operationLogSubjects,
  notificationOutbox,
  notificationOutboxSubjects,
  asyncTasks,
  asyncTaskSubjects,
} from '../../../../db/schema';
import { exactTenantCondition, tenantCondition } from '../../../../lib/tenant';
import { buildWhere, keywordCondition } from '../../../../lib/where-helpers';
import { hasPermission } from '../../../../lib/context';
import type { EntityAnchorResolver, RelationAccessContext, RelationProvider, VisibleEntityAnchor } from '../types';
import { decodeRelationCursor } from '../cursor';
import { relationPage } from '../page';
import { getNotificationEvent, isNotificationEventKey, NOTIFICATION_EVENT_KEYS } from '@zenith/shared/messaging';
import { relationSummaryQuery } from '../summary-query';
import { relationFilterWhere } from '../filters';
import { formatDateTime } from '../../../../lib/datetime';
import { anchorIdsWhere, numericAnchorResolver } from '../anchor-batch';

function notificationTitle(key: string): string {
  return isNotificationEventKey(key) ? getNotificationEvent(key).label : '业务通知';
}

const capabilities = { view: true, open: true };
function auditWhere(anchor: VisibleEntityAnchor, access: RelationAccessContext) {
  return buildWhere(
    exactTenantCondition(operationLogs.tenantId, anchor.tenantId),
    tenantCondition(operationLogs, access.user),
    exists(
      access.db
        .select({ id: operationLogSubjects.operationLogId })
        .from(operationLogSubjects)
        .where(
          and(
            eq(operationLogSubjects.operationLogId, operationLogs.id),
            eq(operationLogSubjects.entityType, anchor.ref.type),
            eq(operationLogSubjects.entityKey, anchor.ref.key),
            exactTenantCondition(operationLogSubjects.tenantId, anchor.tenantId),
          ),
        ),
    ),
  );
}
function notificationWhere(anchor: VisibleEntityAnchor, access: RelationAccessContext) {
  return buildWhere(
    exactTenantCondition(notificationOutbox.tenantId, anchor.tenantId),
    tenantCondition(notificationOutbox, access.user),
    exists(
      access.db
        .select({ id: notificationOutboxSubjects.outboxId })
        .from(notificationOutboxSubjects)
        .where(
          and(
            eq(notificationOutboxSubjects.outboxId, notificationOutbox.id),
            eq(notificationOutboxSubjects.entityType, anchor.ref.type),
            eq(notificationOutboxSubjects.entityKey, anchor.ref.key),
            exactTenantCondition(notificationOutboxSubjects.tenantId, anchor.tenantId),
          ),
        ),
    ),
  );
}
function taskWhere(anchor: VisibleEntityAnchor, access: RelationAccessContext) {
  return buildWhere(
    exactTenantCondition(asyncTasks.tenantId, anchor.tenantId),
    tenantCondition(asyncTasks, access.user),
    exists(
      access.db
        .select({ id: asyncTaskSubjects.taskId })
        .from(asyncTaskSubjects)
        .where(
          and(
            eq(asyncTaskSubjects.taskId, asyncTasks.id),
            eq(asyncTaskSubjects.entityType, anchor.ref.type),
            eq(asyncTaskSubjects.entityKey, anchor.ref.key),
            exactTenantCondition(asyncTaskSubjects.tenantId, anchor.tenantId),
          ),
        ),
    ),
  );
}
export const subjectAnchorResolvers: readonly EntityAnchorResolver[] = [
  numericAnchorResolver('platform.operation-log', async (ids, access) => {
    if (!(await hasPermission('system:log:operation'))) return [];
    const rows = await access.db
      .select({ id: operationLogs.id, title: operationLogs.description, tenantId: operationLogs.tenantId })
      .from(operationLogs)
      .where(buildWhere(anchorIdsWhere(operationLogs.id, ids), tenantCondition(operationLogs, access.user)))
      .limit(ids.length);
    return rows.map((row) => ({
      ref: { type: 'platform.operation-log', key: String(row.id) },
      title: row.title,
      tenantId: row.tenantId,
    }));
  }),
  numericAnchorResolver('notification.outbox', async (ids, access) => {
    if (!(await hasPermission('system:notify-policy:list'))) return [];
    const rows = await access.db
      .select({ id: notificationOutbox.id, title: notificationOutbox.eventKey, tenantId: notificationOutbox.tenantId })
      .from(notificationOutbox)
      .where(buildWhere(anchorIdsWhere(notificationOutbox.id, ids), tenantCondition(notificationOutbox, access.user)))
      .limit(ids.length);
    return rows.map((row) => ({
      ref: { type: 'notification.outbox', key: String(row.id) },
      title: notificationTitle(row.title),
      tenantId: row.tenantId,
    }));
  }),
];
export function subjectProviders(sourceType: CanonicalEntityType): readonly RelationProvider[] {
  const spec = (
    suffix: string,
    target: EntityRelationItem['ref']['type'],
    permission: Exclude<RelationProvider['permissions'], 'authenticated'>,
    list: RelationProvider['list'],
    summaryQuery: NonNullable<RelationProvider['summaryQuery']>,
  ): RelationProvider => ({
    sourceType,
    key: `${sourceType}.${suffix}`,
    permissions: permission,
    descriptor: {
      key: `${sourceType}.${suffix}`,
      labelKey: `relation.common.${suffix}`,
      targetTypes: [target],
      kind: 'activity',
      cardinality: 'many',
      capabilities,
      filters: entityRelationRecordFilters(target, true),
    },
    list,
    summaryQuery,
  });
  return [
    spec(
      'audit',
      'platform.operation-log',
      ['system:log:operation'],
      async (anchor, { cursor, limit, access, filters }) => {
        const before = decodeRelationCursor(cursor);
        const rows = await access.db
          .select({
            id: operationLogs.id,
            title: operationLogs.description,
            attention: sql<boolean>`coalesce(${gte(operationLogs.responseCode, 400)}, false)`,
            createdAt: operationLogs.createdAt,
            status: operationLogs.responseCode,
          })
          .from(operationLogs)
          .where(
            buildWhere(
              auditWhere(anchor, access),
              relationFilterWhere(filters, {
                keyword: [operationLogs.description, operationLogs.module],
                occurredAt: operationLogs.createdAt,
                attention: gte(operationLogs.responseCode, 400),
              }),
              before ? lt(operationLogs.id, before) : undefined,
            ),
          )
          .orderBy(desc(operationLogs.id))
          .limit(limit + 1);
        return relationPage(rows, limit, (row) => ({
          ref: { type: 'platform.operation-log', key: String(row.id) },
          relationKey: `${sourceType}.audit`,
          title: row.title.slice(0, 160),
          occurredAt: formatDateTime(row.createdAt),
          attention: row.attention,
          status: String(row.status ?? ''),
          capabilities,
        }));
      },
      (anchor, { access }) => {
        const visible = auditWhere(anchor, access);
        return relationSummaryQuery(
          access.db.select({ id: operationLogs.id }).from(operationLogs).where(visible),
          access.db
            .select({ id: operationLogs.id })
            .from(operationLogs)
            .where(buildWhere(visible, gte(operationLogs.responseCode, 400))),
        );
      },
    ),
    spec(
      'notifications',
      'notification.outbox',
      ['system:notify-policy:list'],
      async (anchor, { cursor, limit, access, filters }) => {
        const before = decodeRelationCursor(cursor);
        const rows = await access.db
          .select({
            id: notificationOutbox.id,
            title: notificationOutbox.eventKey,
            attention: sql<boolean>`coalesce(${eq(notificationOutbox.status, 'failed')}, false)`,
            createdAt: notificationOutbox.createdAt,
            status: notificationOutbox.status,
          })
          .from(notificationOutbox)
          .where(
            buildWhere(
              notificationWhere(anchor, access),
              relationFilterWhere(filters ? { ...filters, keyword: undefined } : undefined, {
                status: notificationOutbox.status,
                occurredAt: notificationOutbox.createdAt,
                attention: eq(notificationOutbox.status, 'failed'),
              }),
              filters?.keyword
                ? or(
                    keywordCondition(filters.keyword, [notificationOutbox.eventKey], 'ilike'),
                    inArray(
                      notificationOutbox.eventKey,
                      NOTIFICATION_EVENT_KEYS.filter((key) =>
                        getNotificationEvent(key)
                          .label.toLocaleLowerCase()
                          .includes(filters.keyword!.trim().toLocaleLowerCase()),
                      ),
                    ),
                  )
                : undefined,
              before ? lt(notificationOutbox.id, before) : undefined,
            ),
          )
          .orderBy(desc(notificationOutbox.id))
          .limit(limit + 1);
        return relationPage(rows, limit, (row) => ({
          ref: { type: 'notification.outbox', key: String(row.id) },
          relationKey: `${sourceType}.notifications`,
          title: notificationTitle(row.title),
          occurredAt: formatDateTime(row.createdAt),
          attention: row.attention,
          status: row.status,
          origin: { kind: 'activity', eventType: row.title },
          capabilities,
        }));
      },
      (anchor, { access }) => {
        const visible = notificationWhere(anchor, access);
        return relationSummaryQuery(
          access.db.select({ id: notificationOutbox.id }).from(notificationOutbox).where(visible),
          access.db
            .select({ id: notificationOutbox.id })
            .from(notificationOutbox)
            .where(buildWhere(visible, eq(notificationOutbox.status, 'failed'))),
        );
      },
    ),
    spec(
      'tasks',
      'tasks.async',
      ['system:async-task:list'],
      async (anchor, { cursor, limit, access, filters }) => {
        const before = decodeRelationCursor(cursor);
        const rows = await access.db
          .select({
            id: asyncTasks.id,
            title: asyncTasks.title,
            attention: sql<boolean>`coalesce(${eq(asyncTasks.status, 'failed')}, false)`,
            createdAt: asyncTasks.createdAt,
            status: asyncTasks.status,
          })
          .from(asyncTasks)
          .where(
            buildWhere(
              taskWhere(anchor, access),
              relationFilterWhere(filters, {
                keyword: [asyncTasks.title],
                status: asyncTasks.status,
                occurredAt: asyncTasks.createdAt,
                attention: eq(asyncTasks.status, 'failed'),
              }),
              before ? lt(asyncTasks.id, before) : undefined,
            ),
          )
          .orderBy(desc(asyncTasks.id))
          .limit(limit + 1);
        return relationPage(rows, limit, (row) => ({
          ref: { type: 'tasks.async', key: String(row.id) },
          relationKey: `${sourceType}.tasks`,
          title: row.title,
          occurredAt: formatDateTime(row.createdAt),
          attention: row.attention,
          status: row.status,
          capabilities,
        }));
      },
      (anchor, { access }) => {
        const visible = taskWhere(anchor, access);
        return relationSummaryQuery(
          access.db.select({ id: asyncTasks.id }).from(asyncTasks).where(visible),
          access.db
            .select({ id: asyncTasks.id })
            .from(asyncTasks)
            .where(buildWhere(visible, eq(asyncTasks.status, 'failed'))),
        );
      },
    ),
  ];
}
