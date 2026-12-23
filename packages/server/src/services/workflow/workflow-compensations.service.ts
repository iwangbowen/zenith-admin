import { bindWorkflowAttachments, type WorkflowAttachmentInput } from './workflow-attachments.service';
import type { WorkflowAttachment } from '@zenith/shared/workflow';
import { applyWorkflowBusinessOutcome } from './instances/shared';
import { mapInstance } from './instances/mapping';
import { settleInstanceInTx } from './instances/settlement';
import { workflowMonitorScope } from './workflow-access';
import { workflowInstanceOpsContract } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { workflowTransaction } from '../../lib/workflow-jobs/lease';
import { eq, asc, desc, inArray } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { WorkflowCompensationActionStatus, WorkflowCompensationAction } from '@zenith/shared/workflow';
import { db } from '../../db';
import { workflowCompensations, workflowCompensationLogs, workflowInstances, users } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { currentUser } from '../../lib/context';
import { tenantCondition } from '../../lib/tenant';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { enqueueJob } from '../../lib/workflow-jobs/engine';
import { buildWhere } from '../../lib/where-helpers';
import { listRows } from '../../lib/list-query';
import { requireFirstRow } from '../../lib/db-assert';

type Row = typeof workflowCompensations.$inferSelect;
const map = (r: Row) => ({
  id: r.id,
  instanceId: r.instanceId,
  nodeKey: r.nodeKey,
  nodeName: r.nodeName ?? null,
  errorMessage: r.errorMessage ?? null,
  action: r.action,
  status: r.status as 'pending' | 'resolved' | 'terminated',
  compensationActionStatus: (r.compensationActionStatus ?? 'none') as WorkflowCompensationActionStatus,
  failedNodeKey: r.failedNodeKey ?? null,
  resolution: r.resolution ?? null,
  resolvedBy: r.resolvedBy ?? null,
  resolvedAt: formatNullableDateTime(r.resolvedAt),
  createdAt: formatDateTime(r.createdAt),
});

/**
 * 记录补偿工单并返回其 id。
 * - legacy catch：toAdmin=pending 待人工修复；notify/terminate=已闭环存档
 * - 统一失败策略：compensate/notify=pending（compensationActionStatus 跟踪自动动作）
 */
export async function recordCompensation(
  tx: DbExecutor,
  v: {
    instanceId: number;
    nodeKey: string;
    nodeName?: string;
    errorMessage?: string;
    action: string;
    status: 'pending' | 'resolved' | 'terminated';
    compensationActionStatus?: WorkflowCompensationActionStatus;
    failedNodeKey?: string | null;
    actionPayload?: unknown;
    tenantId: number | null;
  },
): Promise<number> {
  const [row] = await tx
    .insert(workflowCompensations)
    .values({
      instanceId: v.instanceId,
      nodeKey: v.nodeKey,
      nodeName: v.nodeName ?? null,
      errorMessage: v.errorMessage?.slice(0, 1000) ?? null,
      action: v.action,
      status: v.status,
      ...(v.status !== 'pending' ? { resolvedAt: new Date(), resolution: `系统策略：${v.action}` } : {}),
      compensationActionStatus: v.compensationActionStatus ?? 'none',
      failedNodeKey: v.failedNodeKey ?? null,
      actionPayload: (v.actionPayload ?? null) as Record<string, unknown> | null,
      tenantId: v.tenantId,
    })
    .returning({ id: workflowCompensations.id });
  await addCompensationLog(tx, {
    compensationId: row.id,
    action: 'auto',
    note: `系统策略：${v.action}；${v.errorMessage ?? ''}`,
    tenantId: v.tenantId,
  });
  return row.id;
}

/** 追加一条补偿工单处理历史（时间线）。 */
export async function addCompensationLog(
  tx: DbExecutor,
  v: {
    compensationId: number;
    action: 'note' | 'attachment' | 'auto' | 'retry' | 'resume' | 'resolve' | 'terminate';
    note?: string | null;
    attachments?: WorkflowAttachment[] | null;
    operatorId?: number | null;
    tenantId: number | null;
  },
): Promise<void> {
  await tx.insert(workflowCompensationLogs).values({
    compensationId: v.compensationId,
    action: v.action,
    note: v.note?.slice(0, 4000) ?? null,
    attachments: (v.attachments ?? null) as Record<string, unknown>[] | null,
    operatorId: v.operatorId ?? null,
    tenantId: v.tenantId,
  });
}

/** 反向/兜底动作执行结果回写（由 compensation_action job handler 调用，无登录上下文）。 */
export async function markCompensationActionResult(
  compensationId: number,
  status: WorkflowCompensationActionStatus,
  note?: string,
): Promise<void> {
  await workflowTransaction(async (tx) => {
    const [row] = await tx
      .update(workflowCompensations)
      .set({ compensationActionStatus: status })
      .where(eq(workflowCompensations.id, compensationId))
      .returning();
    if (row && status !== 'running' && status !== 'pending') {
      await addCompensationLog(tx, {
        compensationId,
        action: 'auto',
        note: `自动动作${status === 'succeeded' ? '成功' : '失败'}${note ? '：' + note : ''}`,
        tenantId: row.tenantId,
      });
    }
  });
}

export async function listCompensations(q: QueryOutputOf<typeof workflowInstanceOpsContract.compensations>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    tenantCondition(workflowCompensations, currentUser()),
    inArray(
      workflowCompensations.instanceId,
      db
        .select({ id: workflowInstances.id })
        .from(workflowInstances)
        .where(await workflowMonitorScope()),
    ),
    q.status ? eq(workflowCompensations.status, q.status) : undefined,
    q.instanceId ? eq(workflowCompensations.instanceId, q.instanceId) : undefined,
  );
  return listRows({
    page,
    pageSize,
    table: workflowCompensations,
    where,
    orderBy: [desc(workflowCompensations.id)],
    map,
  });
}

/** 人工修复：resolve=补偿完成放行（保留实例），terminate=终止实例并取消待办 */
export async function resolveCompensation(id: number, action: 'resolve' | 'terminate', resolution?: string) {
  const row = await findCompensationOr404(id);
  if (row.status !== 'pending') throw new HTTPException(400, { message: '工单已处理' });
  return workflowTransaction(async (tx) => {
    await tx
      .select({ id: workflowInstances.id })
      .from(workflowInstances)
      .where(eq(workflowInstances.id, row.instanceId))
      .for('update');
    const [current] = await tx
      .select()
      .from(workflowCompensations)
      .where(eq(workflowCompensations.id, id))
      .for('update')
      .limit(1);
    if (current?.status !== 'pending') throw new HTTPException(409, { message: '工单已由其他操作处理，请刷新' });
    if (action === 'terminate') {
      const { row: instance } = await settleInstanceInTx(tx, row.instanceId, {
        outcome: 'rejected',
        outcomeReason: 'operations_terminated',
      });
      await applyWorkflowBusinessOutcome(tx, mapInstance(instance), currentUser().userId, resolution ?? '运维终止');
    }
    const [updated] = await tx
      .update(workflowCompensations)
      .set({
        status: action === 'terminate' ? 'terminated' : 'resolved',
        resolution: resolution ?? null,
        resolvedBy: currentUser()?.userId ?? null,
        resolvedAt: new Date(),
      })
      .where(eq(workflowCompensations.id, id))
      .returning();
    await addCompensationLog(tx, {
      compensationId: id,
      action: action === 'terminate' ? 'terminate' : 'resolve',
      note: resolution ?? null,
      operatorId: currentUser()?.userId ?? null,
      tenantId: row.tenantId,
    });
    return map(updated);
  });
}

const mapLog = (r: {
  id: number;
  compensationId: number;
  action: string;
  note: string | null;
  attachments: unknown;
  operatorId: number | null;
  createdAt: Date;
  operatorName?: string | null;
}) => ({
  id: r.id,
  compensationId: r.compensationId,
  action: r.action as 'note' | 'attachment' | 'auto' | 'retry' | 'resume' | 'resolve' | 'terminate',
  note: r.note ?? null,
  attachments: (r.attachments ?? null) as WorkflowAttachment[] | null,
  operatorId: r.operatorId ?? null,
  operatorName: r.operatorName ?? null,
  createdAt: formatDateTime(r.createdAt),
});

async function findCompensationOr404(id: number): Promise<Row> {
  return requireFirstRow(
    db
      .select()
      .from(workflowCompensations)
      .where(
        buildWhere(
          eq(workflowCompensations.id, id),
          tenantCondition(workflowCompensations, currentUser()),
          inArray(
            workflowCompensations.instanceId,
            db
              .select({ id: workflowInstances.id })
              .from(workflowInstances)
              .where(await workflowMonitorScope()),
          ),
        ),
      )
      .limit(1),
    '补偿工单不存在',
  );
}

/** 补偿工单详情（含处理历史时间线）。 */
export async function getCompensationDetail(id: number) {
  const row = await findCompensationOr404(id);
  const logs = await db
    .select({
      id: workflowCompensationLogs.id,
      compensationId: workflowCompensationLogs.compensationId,
      action: workflowCompensationLogs.action,
      note: workflowCompensationLogs.note,
      attachments: workflowCompensationLogs.attachments,
      operatorId: workflowCompensationLogs.operatorId,
      createdAt: workflowCompensationLogs.createdAt,
      operatorName: users.nickname,
    })
    .from(workflowCompensationLogs)
    .leftJoin(users, eq(workflowCompensationLogs.operatorId, users.id))
    .where(eq(workflowCompensationLogs.compensationId, id))
    .orderBy(asc(workflowCompensationLogs.id));
  return { ...map(row), logs: logs.map(mapLog) };
}

/** 追加处理备注 / 附件（任何状态均可，用于沉淀处理过程）。 */
export async function addCompensationNote(id: number, note?: string, attachments?: WorkflowAttachmentInput[]) {
  const row = await findCompensationOr404(id);
  await workflowTransaction(async (tx) => {
    const [instance] = await tx
      .select()
      .from(workflowInstances)
      .where(eq(workflowInstances.id, row.instanceId))
      .for('update')
      .limit(1);
    const bound = await bindWorkflowAttachments(
      tx,
      instance,
      { source: 'compensation', compensationId: id },
      attachments,
    );
    await addCompensationLog(tx, {
      compensationId: id,
      action: bound.length ? 'attachment' : 'note',
      note: note ?? null,
      attachments: bound,
      operatorId: currentUser().userId,
      tenantId: row.tenantId,
    });
  });
  return getCompensationDetail(id);
}

/** 重试失败的自动反向 / 兜底动作（仅 compensationActionStatus='failed' 可重试）。 */
export async function retryCompensationAction(id: number) {
  const row = await findCompensationOr404(id);
  if (row.compensationActionStatus !== 'failed') throw new HTTPException(400, { message: '仅失败的自动动作可重试' });
  const action = (row.actionPayload ?? null) as WorkflowCompensationAction | null;
  if (!action?.type) throw new HTTPException(400, { message: '该工单无可重试的动作配置' });
  const nodeKey = row.failedNodeKey ?? row.nodeKey;
  await db
    .update(workflowCompensations)
    .set({ compensationActionStatus: 'pending' })
    .where(eq(workflowCompensations.id, id));
  await addCompensationLog(db, {
    compensationId: id,
    action: 'retry',
    operatorId: currentUser()?.userId ?? null,
    tenantId: row.tenantId,
  });
  await enqueueJob({
    jobType: 'compensation_action',
    payload: { compensationId: id, instanceId: row.instanceId, nodeKey, error: row.errorMessage ?? '', action },
    instanceId: row.instanceId,
    nodeKey,
    idempotencyKey: `compaction:retry:${id}:${Date.now()}`,
    maxAttempts: (action.maxRetries ?? 3) + 1,
    tenantId: row.tenantId,
  });
  return getCompensationDetail(id);
}
