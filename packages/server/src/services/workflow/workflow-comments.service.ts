import { bindWorkflowAttachments } from './workflow-attachments.service';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { users, workflowComments, workflowInstances, workflowTasks } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { currentUser, setAuditSubjects } from '../../lib/context';
import { isSuperAdmin } from '../../lib/permissions';
import logger from '../../lib/logger';
import { workflowCommentSchema, type WorkflowComment, type CreateWorkflowCommentInput } from '@zenith/shared/workflow';
import { notify } from '../messaging/notification-outbox.service';
import { loadWorkflowUserDisplays } from './workflow-user-helpers';
import { requireRow } from '../../lib/db-assert';
import { exactTenantCondition } from '../../lib/tenant';
import { requireVisibleInstance } from './instances/shared';
import { pickEntity } from '../../lib/entity-map';

type CommentRow = typeof workflowComments.$inferSelect;

export function mapComment(
  row: CommentRow,
  extras: {
    userName?: string | null;
    userAvatar?: string | null;
    mentionNames?: string[] | null;
    parentSummary?: { userName: string | null; content: string } | null;
  } = {},
): WorkflowComment {
  return pickEntity(workflowCommentSchema, row, {
    parentSummary: extras.parentSummary ?? null,
    userName: extras.userName ?? null,
    userAvatar: extras.userAvatar ?? null,
    mentions: Array.isArray(row.mentions) ? row.mentions : [],
    mentionNames: extras.mentionNames ?? null,
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
  });
}

/** 校验当前用户是否为实例参与者（发起人 / 任一任务处理人 / 超管），返回实例行 */
async function assertParticipant(instanceId: number): Promise<typeof workflowInstances.$inferSelect> {
  const user = currentUser();
  const inst = await requireVisibleInstance(instanceId);
  if (isSuperAdmin(user) || inst.initiatorId === user.userId) return inst;
  const involved = await db.$count(
    workflowTasks,
    and(eq(workflowTasks.instanceId, instanceId), eq(workflowTasks.assigneeId, user.userId)),
  );
  if (involved === 0) throw new HTTPException(403, { message: '无权操作该流程' });
  return inst;
}

/** 详情场景：加载实例评论（调用方已完成访问控制） */
export async function loadInstanceCommentsForDetail(
  instanceId: number,
  tenantId: number | null,
): Promise<WorkflowComment[]> {
  const rows = await db
    .select()
    .from(workflowComments)
    .where(and(eq(workflowComments.instanceId, instanceId), exactTenantCondition(workflowComments.tenantId, tenantId)))
    .orderBy(asc(workflowComments.id));
  return mapInstanceComments(rows);
}

export async function mapInstanceComments(rows: readonly CommentRow[]): Promise<WorkflowComment[]> {
  if (rows.length === 0) return [];
  const nameIds = rows.flatMap((r) => [r.userId, ...(Array.isArray(r.mentions) ? r.mentions : [])]);
  const names = await loadWorkflowUserDisplays(nameIds);
  // 回复引用：同实例内自查父评论构建摘要（作者 + 截断内容）
  const byId = new Map(rows.map((r) => [r.id, r]));
  const parentSummaryOf = (r: CommentRow) => {
    if (!r.parentId) return null;
    const parent = byId.get(r.parentId);
    if (!parent) return null;
    return {
      userName: names.get(parent.userId)?.name ?? `用户#${parent.userId}`,
      content: parent.content.length > 60 ? `${parent.content.slice(0, 60)}…` : parent.content,
    };
  };
  return rows.map((r) =>
    mapComment(r, {
      userName: names.get(r.userId)?.name ?? null,
      userAvatar: names.get(r.userId)?.avatar ?? null,
      mentionNames: (Array.isArray(r.mentions) ? r.mentions : []).map((id) => names.get(id)?.name ?? `用户#${id}`),
      parentSummary: parentSummaryOf(r),
    }),
  );
}

export async function listInstanceComments(instanceId: number): Promise<WorkflowComment[]> {
  const inst = await assertParticipant(instanceId);
  return loadInstanceCommentsForDetail(instanceId, inst.tenantId);
}

/** 回复引用在同一实例及租户内解析，提及限实例租户的启用账号。 */
export async function addInstanceComment(
  instanceId: number,
  input: CreateWorkflowCommentInput,
): Promise<WorkflowComment> {
  const inst = await assertParticipant(instanceId);
  setAuditSubjects([{ type: 'workflow.instance', key: String(inst.id), role: 'primary' }], inst.tenantId);
  const allowComment = inst.definitionSnapshot?.flowData?.settings?.allowComment;
  if (allowComment === false) {
    throw new HTTPException(403, { message: '该流程已关闭评论' });
  }
  const user = currentUser();
  const mentions = [...new Set(input.mentions ?? [])].filter((v) => v > 0);
  if (mentions.length > 0) {
    const available = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.id, mentions),
          eq(users.status, 'enabled'),
          exactTenantCondition(users.tenantId, inst.tenantId),
        ),
      );
    if (available.length !== mentions.length)
      throw new HTTPException(400, { message: '提及的用户须为流程所属租户的启用账号' });
  }
  let parentRow: CommentRow | null = null;
  if (input.parentId) {
    const [parent] = await db
      .select()
      .from(workflowComments)
      .where(
        and(
          eq(workflowComments.id, input.parentId),
          eq(workflowComments.instanceId, instanceId),
          exactTenantCondition(workflowComments.tenantId, inst.tenantId),
        ),
      )
      .limit(1);
    parentRow = requireRow(parent, '被回复的评论不存在', 400);
  }
  const row = await db.transaction(async (tx) => {
    if (input.taskId)
      requireRow(
        (
          await tx
            .select({ id: workflowTasks.id })
            .from(workflowTasks)
            .where(and(eq(workflowTasks.id, input.taskId), eq(workflowTasks.instanceId, instanceId)))
            .limit(1)
        )[0],
        '评论任务不属于当前流程',
        400,
      );
    const [created] = await tx
      .insert(workflowComments)
      .values({
        instanceId,
        taskId: input.taskId ?? null,
        parentId: parentRow?.id ?? null,
        userId: user.userId,
        content: input.content,
        mentions,
        attachments: [],
        tenantId: inst.tenantId,
      })
      .returning();
    const attachments = await bindWorkflowAttachments(
      tx,
      inst,
      { source: 'comment', commentId: created.id },
      input.attachments,
      user.userId,
    );
    const [bound] = await tx
      .update(workflowComments)
      .set({ attachments })
      .where(eq(workflowComments.id, created.id))
      .returning();
    return bound;
  });

  // @ 提及：统一走通知中心（站内信适配器自带 WS 实时推送与角标刷新），排除评论人自己
  const mentionTargets = mentions.filter((uid) => uid !== user.userId);
  if (mentionTargets.length > 0) {
    const label = inst.serialNo ? `${inst.title}（${inst.serialNo}）` : inst.title;
    try {
      await notify('workflow.comment.mentioned', {
        recipients: mentionTargets.map((id) => ({ type: 'user' as const, id })),
        vars: {
          instanceId,
          title: label,
          author: user.username,
          summary: input.content.slice(0, 80),
        },
        tenantId: inst.tenantId,
        subjectRefs: [{ type: 'workflow.instance', key: String(inst.id), role: 'primary' }],
        link: `/workflow/applications?instanceId=${instanceId}`,
      });
    } catch (err) {
      logger.error('[workflow comment] mention notify failed', { err, instanceId });
    }
  }

  const names = await loadWorkflowUserDisplays([user.userId, ...mentions, ...(parentRow ? [parentRow.userId] : [])]);
  return mapComment(row, {
    userName: names.get(user.userId)?.name ?? user.username,
    userAvatar: names.get(user.userId)?.avatar ?? null,
    mentionNames: mentions.map((id) => names.get(id)?.name ?? `用户#${id}`),
    parentSummary: parentRow
      ? {
          userName: names.get(parentRow.userId)?.name ?? `用户#${parentRow.userId}`,
          content: parentRow.content.length > 60 ? `${parentRow.content.slice(0, 60)}…` : parentRow.content,
        }
      : null,
  });
}
