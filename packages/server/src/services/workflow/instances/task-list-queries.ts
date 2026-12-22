import type { WorkflowFlowData, WorkflowNodeConfig } from '@zenith/shared/workflow';
import { count, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../../db';
import { users, workflowDefinitions, workflowInstances, workflowTasks } from '../../../db/schema';
import { withPagination } from '../../../lib/where-helpers';
import type { WorkflowListFlow } from './mapping';

const { definitionSnapshot, formData, formSnapshot, draftIntent, ...pendingInstanceColumns } = getTableColumns(workflowInstances);
const pendingFlow = sql`(${definitionSnapshot}->'flowData')`;
const flowNodes = sql`CASE WHEN jsonb_typeof(${pendingFlow}->'nodes') = 'array' THEN ${pendingFlow}->'nodes' ELSE '[]'::jsonb END`;
const pendingNeedsForm = sql`jsonb_path_exists(${pendingFlow}, '$.nodes[*].data ? (@.assigneeType == "approverSelect")')`;
const summaryKeys = sql`(${pendingFlow}#>'{settings,summaryFields}')`;
const pendingHasSummary = sql`jsonb_typeof(${summaryKeys}) = 'array' AND ${summaryKeys} <> '[]'::jsonb`;
const listFlow = sql<WorkflowListFlow>`jsonb_build_object(
  'settings', ${pendingFlow}->'settings',
  'nodes', coalesce((
    SELECT jsonb_agg(jsonb_build_object('data', jsonb_build_object('key', node#>'{data,key}', 'label', node#>'{data,label}')) ORDER BY ordinal)
    FROM jsonb_array_elements(${flowNodes}) WITH ORDINALITY AS flow(node, ordinal)
  ), '[]'::jsonb)
)`;
const activeTask = alias(workflowTasks, 'active_task');
const activeNodeKeys = sql<string[]>`ARRAY(
  SELECT ${activeTask.nodeKey} FROM ${workflowTasks} AS "active_task"
  WHERE ${activeTask.instanceId} = ${workflowInstances.id} AND ${activeTask.status} IN ('pending','waiting')
  GROUP BY ${activeTask.nodeKey} ORDER BY min(${activeTask.id})
)`;

const nameColumns = {
  definitionName: workflowDefinitions.name,
  initiatorName: users.nickname,
  initiatorAvatar: users.avatar,
};

export function selectMyInstanceRows() {
  return db.select({
    inst: { ...pendingInstanceColumns, formData, formSnapshot, draftIntent },
    flowData: listFlow,
    activeNodeKeys,
    ...nameColumns,
  }).from(workflowInstances)
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id));
}

export function selectPendingTaskJoinedInstanceRows() {
  return db.select({
    inst: pendingInstanceColumns,
    flowData: listFlow,
    activeNodeKeys,
    approvalFlow: sql<WorkflowFlowData | null>`CASE WHEN ${pendingNeedsForm} THEN ${pendingFlow} END`,
    approvalNode: sql<WorkflowNodeConfig | null>`(
      SELECT node->'data' FROM jsonb_array_elements(${flowNodes}) AS flow(node)
      WHERE node#>>'{data,key}' = ${workflowTasks.nodeKey} LIMIT 1
    )`,
    formData: sql`CASE WHEN ${pendingNeedsForm} THEN ${formData} WHEN (${pendingHasSummary}) THEN (
      SELECT jsonb_object_agg(summary.key, ${formData}->summary.key)
      FROM jsonb_array_elements_text(${summaryKeys}) AS summary(key)
      WHERE ${formData} ? summary.key
    ) END`.mapWith(formData),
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
