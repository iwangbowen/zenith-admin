import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import {
  entityRelationRecordFilters,
  WORKFLOW_BUSINESS_ENTITY_TYPES,
  type CanonicalEntityType,
  type EntityRelationItem,
} from '@zenith/shared/platform';
import { managedFiles, workflowInstances, workflowTasks } from '../../db/schema';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { exactTenantCondition, tenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { workflowVisibility } from './workflow-visibility';
import { decodeRelationCursor } from '../platform/relations/cursor';
import { assertRelationBudget } from '../platform/relations/runtime';
import type {
  EntityAnchorResolver,
  RelationAccessContext,
  RelationProvider,
  VisibleEntityAnchor,
} from '../platform/relations/types';
import { relationFilterWhere, matchesRelationKeyword } from '../platform/relations/filters';
import { formatDateTime } from '../../lib/datetime';
import { createWorkflowArchiveRedactionCheck, workflowArchiveNeedsRedaction } from './workflow-print-access';
import { anchorIdsWhere, numericAnchorResolver } from '../platform/relations/anchor-batch';

const permissions = ['workflow:instance:list', 'workflow:task:handle', 'workflow:instance:monitor'] as const;
const capabilities = { view: true, open: true };
const empty = () => ({ items: [], hasMore: false, nextCursor: null });
const columns = {
  id: workflowInstances.id,
  title: workflowInstances.title,
  tenantId: workflowInstances.tenantId,
  initiatorId: workflowInstances.initiatorId,
  archivedAt: workflowInstances.archivedAt,
  definitionSnapshot: workflowInstances.definitionSnapshot,
  formSnapshot: workflowInstances.formSnapshot,
};
const fileJoin = and(
  eq(workflowInstances.archiveFileId, managedFiles.id),
  sql`${managedFiles.tenantId} is not distinct from ${workflowInstances.tenantId}`,
  eq(managedFiles.visibility, 'restricted'),
  eq(managedFiles.gcState, 'live'),
  isNotNull(workflowInstances.archiveSha256),
);
function idOf(key: string) {
  const id = Number(key);
  return /^[1-9]\d*$/.test(key) && Number.isSafeInteger(id) && id <= 2_147_483_647 ? id : undefined;
}
async function archiveReadable(
  row:
    | typeof workflowInstances.$inferSelect
    | {
        id: number;
        initiatorId: number;
        definitionSnapshot: (typeof workflowInstances.$inferSelect)['definitionSnapshot'];
        formSnapshot: unknown;
      },
  access: RelationAccessContext,
) {
  const tasks = await access.db
    .select({ nodeKey: workflowTasks.nodeKey, assigneeId: workflowTasks.assigneeId })
    .from(workflowTasks)
    .where(and(eq(workflowTasks.instanceId, row.id), eq(workflowTasks.assigneeId, access.user.userId)));
  return !(await workflowArchiveNeedsRedaction({ ...row, tasks }, access.db));
}

/** The instance owns one immutable archive; its key never exposes a generic storage URL. */
export const workflowArchiveAnchorResolvers: readonly EntityAnchorResolver[] = [
  numericAnchorResolver('workflow.archive', (ids, access) =>
    runWithCurrentUser(access.user, async () => {
      if (!(await hasPermission(...permissions))) return [];
      const rows = await access.db
        .select(columns)
        .from(workflowInstances)
        .innerJoin(managedFiles, fileJoin)
        .where(
          buildWhere(
            anchorIdsWhere(workflowInstances.id, ids),
            tenantCondition(workflowInstances, access.user),
            isNotNull(workflowInstances.archivedAt),
            await workflowVisibility(access),
          ),
        )
        .limit(ids.length);
      if (!rows.length) return [];
      const tasks = await access.db
        .select({
          instanceId: workflowTasks.instanceId,
          nodeKey: workflowTasks.nodeKey,
          assigneeId: workflowTasks.assigneeId,
        })
        .from(workflowTasks)
        .where(
          and(
            anchorIdsWhere(
              workflowTasks.instanceId,
              rows.map((row) => row.id),
            ),
            eq(workflowTasks.assigneeId, access.user.userId),
          ),
        );
      const tasksByInstance = new Map<number, typeof tasks>();
      for (const task of tasks) {
        const bucket = tasksByInstance.get(task.instanceId) ?? [];
        bucket.push(task);
        tasksByInstance.set(task.instanceId, bucket);
      }
      const needsRedaction = createWorkflowArchiveRedactionCheck(access.db);
      const anchors: VisibleEntityAnchor[] = [];
      for (const row of rows) {
        if (await needsRedaction({ ...row, tasks: tasksByInstance.get(row.id) ?? [] })) continue;
        anchors.push({
          ref: { type: 'workflow.archive', key: String(row.id) },
          title: `${row.title} · 审批归档件`,
          tenantId: row.tenantId,
        });
      }
      return anchors;
    }),
  ),
];

function archiveProvider(sourceType: CanonicalEntityType): RelationProvider {
  const key = `${sourceType}.archives`;
  return {
    sourceType,
    key,
    permissions,
    descriptor: {
      key,
      labelKey: 'relation.workflow.archives',
      targetTypes: ['workflow.archive'],
      filters: entityRelationRecordFilters('workflow.archive'),
      kind: 'derived',
      cardinality: sourceType === 'workflow.instance' ? 'one' : 'many',
      capabilities,
    },
    list: (anchor, { cursor, limit, access, filters }) =>
      runWithCurrentUser(access.user, async () => {
        if (!(await hasPermission(...permissions))) return empty();
        const id = idOf(anchor.ref.key);
        const business = WORKFLOW_BUSINESS_ENTITY_TYPES.find((item) => item.entityType === sourceType);
        if (id === undefined || (sourceType !== 'workflow.instance' && !business)) return empty();
        let before = decodeRelationCursor(cursor);
        const visible: EntityRelationItem[] = [];
        let scanned = 0;
        let exhausted = false;
        while (visible.length <= limit) {
          assertRelationBudget(access);
          if (scanned >= 256 || (scanned > 0 && access.deadlineAt && access.deadlineAt - performance.now() < 150))
            break;
          const rows = await access.db
            .select(columns)
            .from(workflowInstances)
            .innerJoin(managedFiles, fileJoin)
            .where(
              buildWhere(
                sourceType === 'workflow.instance'
                  ? eq(workflowInstances.id, id)
                  : and(eq(workflowInstances.bizType, business!.bizType), eq(workflowInstances.bizId, anchor.ref.key)),
                exactTenantCondition(workflowInstances.tenantId, anchor.tenantId),
                tenantCondition(workflowInstances, access.user),
                await workflowVisibility(access),
                isNotNull(workflowInstances.archivedAt),
                relationFilterWhere(filters, {
                  keyword: [workflowInstances.title],
                  occurredAt: workflowInstances.archivedAt,
                }),
                before ? lt(workflowInstances.id, before) : undefined,
              ),
            )
            .orderBy(desc(workflowInstances.id))
            .limit(32);
          for (const row of rows) {
            before = row.id;
            scanned++;
            assertRelationBudget(access);
            if (!(await archiveReadable(row, access))) continue;
            visible.push({
              ref: { type: 'workflow.archive', key: String(row.id) },
              title: `${row.title} · 审批归档件`,
              relationKey: key,
              occurredAt: row.archivedAt ? formatDateTime(row.archivedAt) : undefined,
              capabilities,
            });
            if (visible.length > limit) break;
          }
          if (rows.length < 32 && visible.length <= limit) {
            exhausted = true;
            break;
          }
        }
        const items = visible.slice(0, limit),
          hasMore = visible.length > limit || !exhausted;
        return {
          items,
          hasMore,
          nextCursor: hasMore ? (visible.length > limit ? items[items.length - 1].ref.key : String(before)) : null,
        };
      }),
  };
}
export const workflowArchiveRelationProviders: readonly RelationProvider[] = [
  archiveProvider('workflow.instance'),
  ...WORKFLOW_BUSINESS_ENTITY_TYPES.map(({ entityType }) => archiveProvider(entityType)),
  {
    sourceType: 'workflow.archive',
    key: 'workflow.archive.instance',
    permissions,
    descriptor: {
      key: 'workflow.archive.instance',
      labelKey: 'relation.workflow.archive.instance',
      targetTypes: ['workflow.instance'],
      filters: { keyword: true },
      kind: 'direct',
      cardinality: 'one',
      capabilities,
    },
    list: (anchor: VisibleEntityAnchor, { access, filters }) =>
      runWithCurrentUser(access.user, async () => {
        const row = await workflowArchiveAnchorResolvers[0].resolve(anchor.ref, access);
        if (
          !row ||
          row.tenantId !== anchor.tenantId ||
          !matchesRelationKeyword(filters?.keyword, row.title, row.ref.key)
        )
          return empty();
        return {
          items: [
            {
              ref: { type: 'workflow.instance' as const, key: row.ref.key },
              relationKey: 'workflow.archive.instance',
              title: row.title.replace(/ · 审批归档件$/, ''),
              capabilities,
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }),
  },
];
