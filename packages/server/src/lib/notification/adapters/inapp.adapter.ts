/**
 * 站内信渠道适配器。
 *
 * 管理端写 `in_app_messages` 并推 WebSocket，会员写入会员收件箱。
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { InAppMessageType, NotificationRecipient } from '@zenith/shared/messaging';
import { db } from '../../../db';
import { inAppMessages, members, users } from '../../../db/schema';
import { createMemberNotification } from '../../../services/member/member-notifications.service';
import { formatDateTime } from '../../datetime';
import { scheduleSendToUsersReliable } from '../../ws-outbox';
import { exactTenantCondition } from '../../tenant';
import type { DeliveryContext, DeliveryResult, NotificationChannelAdapter } from '../types';

/** 事件未声明 inAppType 时的语气兜底：重要程度不等于警示，只有 critical 视为错误 */
function defaultInAppType(severity: string): InAppMessageType {
  return severity === 'critical' ? 'error' : 'info';
}

async function userExists(id: number): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
  return Boolean(row);
}

async function sendToMember(ctx: DeliveryContext, memberId: number): Promise<DeliveryResult> {
  const bizId = ctx.dedupeKey ? createHash('sha256').update(ctx.dedupeKey).digest('hex') : null;
  const input = {
    memberId,
    type: 'system',
    title: Array.from(ctx.title).slice(0, 128).join(''),
    content: Array.from(ctx.content).slice(0, 512).join(''),
    bizId,
  };
  if (ctx.eventKey === 'member.lifecycle.onboarding' || ctx.eventKey === 'member.lifecycle.expiring') {
    return db.transaction(async (tx) => {
      const [member] = await tx
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            eq(members.id, memberId),
            exactTenantCondition(members.tenantId, ctx.tenantId),
            eq(members.status, 'active'),
            isNull(members.deletedAt),
            isNull(members.deactivationRequestedAt),
          ),
        )
        .for('update')
        .limit(1);
      if (!member) return { suppressed: 'source_unavailable' };
      // The member row also serializes retries of this inbox write.
      await createMemberNotification(input, tx);
      return {};
    });
  }
  if (bizId) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-inapp:${memberId}:${bizId}`}, 0))`);
      await createMemberNotification(input, tx);
    });
  } else {
    await createMemberNotification(input);
  }
  return {};
}

export const inAppAdapter: NotificationChannelAdapter = {
  channel: 'inapp',

  async resolveAddress(recipient: NotificationRecipient): Promise<string | null> {
    // 派发层按通知租户检查会员账号。
    if (recipient.type === 'member') return `m:${recipient.id}`;
    if (recipient.type !== 'user') return null;
    return (await userExists(recipient.id)) ? String(recipient.id) : null;
  },

  async send(ctx: DeliveryContext): Promise<DeliveryResult> {
    const userId = ctx.target.subjectId;
    if (userId === null) throw new Error('站内信收件人缺少用户 ID');
    if (ctx.target.recipient.type === 'member') return sendToMember(ctx, userId);

    const type = ctx.options?.inapp?.type ?? ctx.event.inAppType ?? defaultInAppType(ctx.event.severity);
    const [inserted] = await db
      .insert(inAppMessages)
      .values({
        userId,
        title: ctx.title,
        content: ctx.content,
        type,
        source: 'system',
        eventKey: ctx.eventKey,
        link: ctx.link,
        dedupeKey: ctx.dedupeKey,
        tenantId: ctx.tenantId,
      })
      .onConflictDoNothing({ target: inAppMessages.dedupeKey })
      .returning();

    // 命中幂等键时不产生新消息，也就没有必要再推一次 WebSocket
    if (!inserted) return {};

    scheduleSendToUsersReliable([{ userId }], {
      type: 'in-app-message:new',
      payload: {
        id: inserted.id,
        templateId: null,
        templateName: null,
        userId,
        username: null,
        title: ctx.title,
        content: ctx.content,
        type,
        isRead: false,
        readAt: null,
        source: 'system',
        eventKey: ctx.eventKey,
        senderId: null,
        senderName: null,
        link: ctx.link,
        createdAt: formatDateTime(inserted.createdAt),
      },
    });
    return { providerMsgId: String(inserted.id) };
  },
};
