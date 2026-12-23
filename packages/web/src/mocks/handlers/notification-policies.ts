import {
  DEFAULT_NOTIFICATION_RECIPIENT_SETTINGS,
  buildNotificationMatrix,
  buildNotificationPolicyEvents,
  getNotificationEvent,
  isNotificationEventKey,
  NOTIFICATION_TEMPLATE_PLACEHOLDER,
  notificationPolicyContract,
  notificationPreferenceContract,
  resolveNotificationPreferenceChange,
  type NotificationOverrideLookup,
  type NotificationRecipientSettings,
} from '@zenith/shared/messaging';
import { mock } from '@/mocks/utils/contract';
import { badRequest, forbidden, notFound, unauthorized } from '@/mocks/utils/handlers';
import { currentMockSession, mockUserPermissions } from '@/mocks/utils/auth';
import {
  mockNotificationDispatches,
  mockNotificationOutboxes,
  recordMockNotification,
} from '@/mocks/data/entity-subjects';
import { matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import { mockDateTime } from '@/mocks/utils/date';
import { getNextInAppMessageId, mockInAppMessages } from '@/mocks/data/in-app-messages';
import { mockEmailSendLogs } from '@/mocks/data/email-send-logs';

const overrides = new Map<string, { enabled: boolean; locked: boolean }>();
const findOverride: NotificationOverrideLookup = (tenantId, key, channel) =>
  overrides.get(`${tenantId}:${key}:${channel}`);
const preferences = new Map<number, Map<string, boolean>>();
const settings = new Map<number, NotificationRecipientSettings>();
function scopeTenantId(session: NonNullable<ReturnType<typeof currentMockSession>>) {
  return session.viewingTenantId ?? session.user.tenantId ?? null;
}

function renderMockNotification(template: string) {
  return template.replace(NOTIFICATION_TEMPLATE_PLACEHOLDER, (_, key: string) => `示例${key}`);
}

function authorize(request: Request, permission: string) {
  const session = currentMockSession(request);
  if (!session) return unauthorized('请先登录', { status: 401 });
  const permissions = mockUserPermissions(session.user);
  return permissions.includes('*') || permissions.includes(permission)
    ? null
    : forbidden('没有通知策略权限', { status: 403 });
}

export const notificationPoliciesHandlers = [
  mock(notificationPolicyContract.outboxDetail, ({ request, params, ok }) => {
    const error = authorize(request, 'system:notify-policy:list');
    if (error) return error;
    const session = currentMockSession(request)!;
    const tenantId = session.viewingTenantId ?? session.user.tenantId ?? null;
    const row = mockNotificationOutboxes.find((entry) => entry.id === params.id && entry.tenantId === tenantId);
    return row ? ok(row) : notFound('通知事件不存在', { status: 404 });
  }),
  mock(notificationPolicyContract.events, ({ request, ok }) => {
    const error = authorize(request, 'system:notify-policy:list');
    if (error) return error;
    return ok(buildNotificationPolicyEvents(scopeTenantId(currentMockSession(request)!), findOverride));
  }),
  mock(notificationPolicyContract.dispatches, ({ request, query, ok, paginate }) => {
    const error = authorize(request, 'system:notify-policy:list');
    if (error) return error;
    const session = currentMockSession(request)!;
    const tenantId = session.viewingTenantId ?? session.user.tenantId ?? null;
    return ok(
      paginate(
        mockNotificationDispatches
          .filter(
            (row) =>
              row.tenantId === tenantId &&
              matchesFilter(row.eventKey, query.eventKey) &&
              matchesFilter(row.channel, query.channel) &&
              matchesFilter(row.decision, query.decision) &&
              matchesFilter(row.recipientType, query.recipientType) &&
              matchesFilter(row.recipientId, query.recipientId) &&
              withinDateRange(row.createdAt, query.startTime, query.endTime),
          )
          .toReversed(),
      ),
    );
  }),
  mock(notificationPolicyContract.dispatchContent, ({ request, params, ok }) => {
    const error = authorize(request, 'system:notify-policy:list');
    if (error) return error;
    const tenantId = scopeTenantId(currentMockSession(request)!);
    const row = mockNotificationDispatches.find((entry) => entry.id === params.id && entry.tenantId === tenantId);
    if (!row) return notFound('投递记录不存在', { status: 404 });
    const unavailable = { status: 'unavailable' } as const;
    if (row.channel !== 'email' && (row.channel !== 'inapp' || row.recipientType !== 'user')) return ok(unavailable);
    const permission = row.channel === 'email' ? 'system:email-send-log:list' : 'system:in-app-message:list';
    const channelError = authorize(request, permission);
    if (channelError) return channelError;
    if (row.providerMsgId) {
      if (row.channel === 'inapp' && row.decision === 'sent') {
        const message = mockInAppMessages.find(
          (message) =>
            String(message.id) === row.providerMsgId &&
            message.userId === row.recipientId &&
            message.eventKey === row.eventKey &&
            message.source === 'system',
        );
        return ok(
          message
            ? {
                status: 'available',
                source: 'original',
                title: message.title,
                content: message.content,
                format: 'text',
              }
            : unavailable,
        );
      }
      if (row.channel === 'email' && tenantId === null && (row.decision === 'sent' || row.decision === 'failed')) {
        const message = mockEmailSendLogs.find(
          (message) =>
            String(message.id) === row.providerMsgId &&
            message.userId === (row.recipientType === 'user' ? row.recipientId : null) &&
            message.source === 'system' &&
            message.status === (row.decision === 'sent' ? 'success' : 'failed') &&
            (row.recipientType !== 'external' || message.toEmail === row.recipientAddress),
        );
        return ok(
          message
            ? {
                status: 'available',
                source: 'original',
                title: message.subject,
                content: message.content,
                format: 'html',
              }
            : unavailable,
        );
      }
      return ok(unavailable);
    }
    if (
      row.decision === 'sent' ||
      row.decision === 'deduped' ||
      !isNotificationEventKey(row.eventKey) ||
      row.eventKey === 'platform.entity.changed' ||
      !mockNotificationOutboxes.some(
        (outbox) => outbox.id === row.outboxId && outbox.eventKey === row.eventKey && outbox.tenantId === tenantId,
      )
    ) {
      return ok(unavailable);
    }
    const event = getNotificationEvent(row.eventKey);
    return ok({
      status: 'available',
      source: 'preview',
      format: 'text',
      title: renderMockNotification(event.title),
      content: renderMockNotification(event.content),
    });
  }),
  mock(notificationPolicyContract.testFire, ({ request, body, ok }) => {
    const error = authorize(request, 'system:notify-policy:test');
    if (error) return error;
    if (!isNotificationEventKey(body.eventKey)) return badRequest('通知事件不存在', { status: 400 });
    const session = currentMockSession(request)!;
    if (session.viewingTenantId != null || session.user.tenantId != null)
      return forbidden('演示通知仅支持平台作用域', { status: 403 });
    const event = getNotificationEvent(body.eventKey);
    const messageId = getNextInAppMessageId();
    mockInAppMessages.unshift({
      id: messageId,
      userId: session.user.id,
      username: session.user.username,
      eventKey: body.eventKey,
      title: renderMockNotification(event.title),
      content: renderMockNotification(event.content),
      type: 'info',
      source: 'system',
      templateId: null,
      templateName: null,
      senderId: null,
      senderName: null,
      isRead: false,
      readAt: null,
      link: null,
      createdAt: mockDateTime(),
    });
    return ok({ outboxId: recordMockNotification(body.eventKey, [], session.user.id, messageId) });
  }),
  mock(notificationPolicyContract.saveOverride, ({ request, body, ok }) => {
    const error = authorize(request, 'system:notify-policy:save');
    if (error) return error;
    const tenantId = scopeTenantId(currentMockSession(request)!);
    overrides.set(`${tenantId}:${body.eventKey}:${body.channel}`, { enabled: body.enabled, locked: body.locked });
    return ok(null);
  }),
  mock(notificationPolicyContract.resetOverride, ({ request, body, ok }) => {
    const error = authorize(request, 'system:notify-policy:save');
    if (error) return error;
    const tenantId = scopeTenantId(currentMockSession(request)!);
    overrides.delete(`${tenantId}:${body.eventKey}:${body.channel}`);
    return ok(null);
  }),
];

export const notificationPreferencesHandlers = [
  mock(notificationPreferenceContract.matrix, ({ request, ok }) => {
    const session = currentMockSession(request);
    if (!session) return unauthorized('请先登录', { status: 401 });
    const values = preferences.get(session.user.id);
    return ok(
      buildNotificationMatrix('user', scopeTenantId(session), findOverride, (key, channel) =>
        values?.get(`${key}|${channel}`),
      ),
    );
  }),
  mock(notificationPreferenceContract.saveMatrix, ({ request, body, ok }) => {
    const session = currentMockSession(request);
    if (!session) return unauthorized('请先登录', { status: 401 });
    const tenantId = scopeTenantId(session);
    const values = new Map(preferences.get(session.user.id));
    for (const item of body.items) {
      const change = resolveNotificationPreferenceChange(item, 'user', tenantId, findOverride);
      if ('error' in change) return badRequest(change.error, { status: 400 });
      const key = `${item.eventKey}|${item.channel}`;
      if (item.enabled === change.defaultEnabled) values.delete(key);
      else values.set(key, item.enabled);
    }
    preferences.set(session.user.id, values);
    return ok(null);
  }),
  mock(notificationPreferenceContract.settings, ({ request, ok }) => {
    const session = currentMockSession(request);
    if (!session) return unauthorized('请先登录', { status: 401 });
    return ok(
      settings.get(session.user.id) ?? {
        ...DEFAULT_NOTIFICATION_RECIPIENT_SETTINGS,
        recipientType: 'user',
        recipientId: session.user.id,
        updatedAt: mockDateTime(),
      },
    );
  }),
  mock(notificationPreferenceContract.saveSettings, ({ request, body, ok }) => {
    const session = currentMockSession(request);
    if (!session) return unauthorized('请先登录', { status: 401 });
    const saved: NotificationRecipientSettings = {
      ...body,
      recipientType: 'user',
      recipientId: session.user.id,
      updatedAt: mockDateTime(),
    };
    settings.set(session.user.id, saved);
    return ok(saved);
  }),
];
