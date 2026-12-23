import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  getNotificationEvent,
  isNotificationEventKey,
  type NotificationDispatchContent,
} from '@zenith/shared/messaging';
import { loadSanitizeHtml } from '../../lib/lazy-html-sanitizer';
import { db } from '../../db';
import { emailSendLogs, inAppMessages, notificationDispatches, notificationOutbox } from '../../db/schema';
import { hasPermission } from '../../lib/context';
import { exactTenantCondition, tenantScope } from '../../lib/tenant';
import { normalizeTemplateVars } from '../../lib/notification/template-vars';
import { renderTemplate } from '../../lib/sms-sender';
import { buildWhere } from '../../lib/where-helpers';

type Dispatch = typeof notificationDispatches.$inferSelect;

function emailContent(title: string, html: string, source: 'original' | 'preview'): NotificationDispatchContent {
  return {
    status: 'available',
    source,
    title,
    // Keep formatting and visible text. Strip remote assets and links, including signed unsubscribe URLs.
    content: loadSanitizeHtml()(html, {
      allowedTags: [
        'p',
        'br',
        'hr',
        'div',
        'span',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'b',
        'strong',
        'i',
        'em',
        'u',
        'blockquote',
        'pre',
        'code',
        'ul',
        'ol',
        'li',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
      ],
      allowedAttributes: {},
    }),
    format: 'html',
  };
}

async function findOriginalContent(dispatch: Dispatch): Promise<NotificationDispatchContent> {
  const ref = dispatch.providerMsgId;
  const recordId = Number(ref);
  if (!ref || !/^[1-9]\d*$/.test(ref) || recordId > 2_147_483_647) return { status: 'unavailable' };

  if (dispatch.channel === 'inapp') {
    if (dispatch.recipientType !== 'user' || dispatch.recipientId === null || dispatch.decision !== 'sent')
      return { status: 'unavailable' };
    const [row] = await db
      .select({ title: inAppMessages.title, content: inAppMessages.content })
      .from(inAppMessages)
      .where(
        and(
          eq(inAppMessages.id, recordId),
          exactTenantCondition(inAppMessages.tenantId, dispatch.tenantId),
          eq(inAppMessages.userId, dispatch.recipientId),
          eq(inAppMessages.eventKey, dispatch.eventKey),
          eq(inAppMessages.source, 'system'),
        ),
      )
      .limit(1);
    return row ? { status: 'available', source: 'original', ...row, format: 'text' } : { status: 'unavailable' };
  }

  if (
    (dispatch.decision !== 'sent' && dispatch.decision !== 'failed') ||
    (dispatch.recipientType === 'user' && dispatch.recipientId === null) ||
    (dispatch.recipientType === 'external' && !dispatch.recipientAddress)
  )
    return { status: 'unavailable' };
  const [row] = await db
    .select({ subject: emailSendLogs.subject, content: emailSendLogs.content })
    .from(emailSendLogs)
    .where(
      buildWhere(
        eq(emailSendLogs.id, recordId),
        exactTenantCondition(emailSendLogs.tenantId, dispatch.tenantId),
        exactTenantCondition(emailSendLogs.userId, dispatch.recipientType === 'user' ? dispatch.recipientId : null),
        eq(emailSendLogs.source, 'system'),
        eq(emailSendLogs.status, dispatch.decision === 'sent' ? 'success' : 'failed'),
        dispatch.recipientType === 'external' && dispatch.recipientAddress
          ? eq(emailSendLogs.toEmail, dispatch.recipientAddress)
          : undefined,
      ),
    )
    .limit(1);
  return row ? emailContent(row.subject, row.content, 'original') : { status: 'unavailable' };
}

export async function getNotificationDispatchContent(id: number): Promise<NotificationDispatchContent> {
  const [dispatch] = await db
    .select()
    .from(notificationDispatches)
    .where(buildWhere(eq(notificationDispatches.id, id), tenantScope(notificationDispatches)))
    .limit(1);
  if (!dispatch) throw new HTTPException(404, { message: '投递记录不存在' });

  if (dispatch.channel !== 'email' && (dispatch.channel !== 'inapp' || dispatch.recipientType !== 'user')) {
    return { status: 'unavailable' };
  }
  const permission = dispatch.channel === 'email' ? 'system:email-send-log:list' : 'system:in-app-message:list';
  if (!(await hasPermission(permission))) throw new HTTPException(403, { message: '没有查看该渠道通知内容的权限' });
  if (dispatch.providerMsgId) return findOriginalContent(dispatch);
  if (
    dispatch.decision === 'sent' ||
    dispatch.decision === 'deduped' ||
    dispatch.outboxId === null ||
    !isNotificationEventKey(dispatch.eventKey) ||
    dispatch.eventKey === 'platform.entity.changed'
  ) {
    return { status: 'unavailable' };
  }

  const [outbox] = await db
    .select({ vars: notificationOutbox.vars, channelOptions: notificationOutbox.channelOptions })
    .from(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.id, dispatch.outboxId),
        exactTenantCondition(notificationOutbox.tenantId, dispatch.tenantId),
        eq(notificationOutbox.eventKey, dispatch.eventKey),
      ),
    )
    .limit(1);
  if (!outbox) return { status: 'unavailable' };

  const event = getNotificationEvent(dispatch.eventKey);
  const vars = normalizeTemplateVars(outbox.vars);
  const email = dispatch.channel === 'email' ? outbox.channelOptions?.email : undefined;
  const title = email?.subject || renderTemplate(event.title, vars);
  return email?.html
    ? emailContent(title, email.html, 'preview')
    : { status: 'available', source: 'preview', title, content: renderTemplate(event.content, vars), format: 'text' };
}
