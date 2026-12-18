import type { WorkflowFlowData } from '@zenith/shared/workflow';
import { count, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import { db } from '../../../db';
import { users, workflowDefinitions, workflowInstances, workflowTasks } from '../../../db/schema';
import { withPagination } from '../../../lib/where-helpers';

const { definitionSnapshot, formData, formSnapshot, draftIntent: _draftIntent, ...pendingInstanceColumns } = getTableColumns(workflowInstances);
const pendingFlow = sql<WorkflowFlowData | null>`(${definitionSnapshot}->'flowData')`;
const pendingNeedsForm = sql`jsonb_path_exists(${pendingFlow}, '$.nodes[*].data ? (@.assigneeType == "approverSelect")')`;
const pendingHasSummary = sql`jsonb_typeof(${pendingFlow}#>'{settings,summaryFields}') = 'array' AND ${pendingFlow}#>'{settings,summaryFields}' <> '[]'::jsonb`;

const nameColumns = {
  definitionName: workflowDefinitions.name,
  initiatorName: users.nickname,
  initiatorAvatar: users.avatar,
};

export function selectPendingTaskJoinedInstanceRows() {
  return db.select({
    inst: pendingInstanceColumns,
    flowData: pendingFlow,
    formData: sql`CASE WHEN ${pendingNeedsForm} OR (${pendingHasSummary}) THEN ${formData} END`.mapWith(formData),
    formSnapshot: sql`CASE WHEN (${pendingHasSummary}) THEN ${formSnapshot} END`.mapWith(formSnapshot),
    customAction: sql<boolean>`coalesce(${definitionSnapshot}#>>'{customForm,actionComponent}', '') <> ''`,
    ...nameColumns,
    task: {
      id: workflowTasks.id,
      nodeType: workflowTasks.nodeType,
      nodeKey: workflowTasks.nodeKey,
      nodeName: workflowTasks.nodeName,
      taskKind: workflowTasks.taskKind,
      activationId: workflowTasks.activationId,
      delegatedFromId: workflowTasks.delegatedFromId,
      delegationMode: workflowTasks.delegationMode,
      slaDeadline: workflowTasks.slaDeadline,
    },
  }).from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id));
}

/** 抄送/已办列表共用的 count + 分页双查询（并行执行） */
export async function queryTaskJoinedInstancePage(opts: { where: SQL | undefined; orderBy: SQL; page: number; pageSize: number }) {
  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count() })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .where(opts.where),
    withPagination(
      db.select({ inst: workflowInstances, ...nameColumns, task: workflowTasks })
        .from(workflowTasks)
        .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
        .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
        .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
        .where(opts.where)
        .orderBy(opts.orderBy)
        .$dynamic(),
      opts.page, opts.pageSize,
    ),
  ]);
  return { total: Number(total), rows };
}
