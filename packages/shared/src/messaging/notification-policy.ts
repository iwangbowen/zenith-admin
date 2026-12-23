import { NOTIFICATION_EVENT_GROUP_LABELS, type NotificationChannel, type NotificationEventGroup } from './constants';
import type { NotificationPolicyChannel, NotificationPolicyEvent } from './contracts/notification-policies';
import type { NotificationMatrixEvent, NotificationMatrixGroup } from './contracts/notification-preferences';
import {
  NOTIFICATION_EVENT_KEYS,
  eventAvailableChannels,
  getNotificationEvent,
  isNotificationEventKey,
  supportsNotificationPreference,
  type NotificationEventKey,
  type PersonalNotificationRecipientType,
} from './notification-events';
import type { SaveNotificationPreferenceItem } from './validation';

type ChannelOverride = { enabled: boolean; locked: boolean };
export type NotificationOverrideLookup = (
  tenantId: number | null,
  eventKey: NotificationEventKey,
  channel: NotificationChannel,
) => ChannelOverride | undefined;

export const DEFAULT_NOTIFICATION_RECIPIENT_SETTINGS = {
  globalMuted: false,
  timezone: 'Asia/Shanghai',
  quietStart: null,
  quietEnd: null,
  digestMode: 'realtime',
  digestHour: 9,
} as const;

export function getNotificationPolicyChannel(
  key: NotificationEventKey,
  channel: NotificationChannel,
  tenantId: number | null,
  findOverride: NotificationOverrideLookup,
): NotificationPolicyChannel {
  const event = getNotificationEvent(key);
  const inherited = tenantId === null ? undefined : findOverride(null, key, channel);
  const override = findOverride(tenantId, key, channel);
  return {
    channel,
    available: eventAvailableChannels(event).includes(channel),
    defaultEnabled: inherited?.enabled ?? event.defaultChannels.includes(channel),
    defaultLocked: inherited?.locked ?? false,
    override: override ? { enabled: override.enabled, locked: override.locked } : null,
  };
}

export function buildNotificationPolicyEvents(
  tenantId: number | null,
  findOverride: NotificationOverrideLookup,
): NotificationPolicyEvent[] {
  return NOTIFICATION_EVENT_KEYS.flatMap((key) => {
    const event = getNotificationEvent(key);
    if (event.hidden) return [];
    return [
      {
        key,
        group: event.group,
        groupLabel: NOTIFICATION_EVENT_GROUP_LABELS[event.group],
        label: event.label,
        description: event.description,
        severity: event.severity,
        mandatory: event.mandatory === true,
        bypassQuietHours: event.bypassQuietHours === true || event.severity === 'critical',
        channels: eventAvailableChannels(event).map((channel) =>
          getNotificationPolicyChannel(key, channel, tenantId, findOverride),
        ),
      },
    ];
  });
}

export function buildNotificationMatrix(
  recipientType: PersonalNotificationRecipientType,
  tenantId: number | null,
  findOverride: NotificationOverrideLookup,
  findPreference: (key: NotificationEventKey, channel: NotificationChannel) => boolean | undefined,
): NotificationMatrixGroup[] {
  const groups = new Map<NotificationEventGroup, NotificationMatrixEvent[]>();
  for (const key of NOTIFICATION_EVENT_KEYS) {
    const event = getNotificationEvent(key);
    if (!supportsNotificationPreference(event, recipientType)) continue;
    const events = groups.get(event.group) ?? [];
    events.push({
      key,
      label: event.label,
      description: event.description,
      severity: event.severity,
      mandatory: event.mandatory === true,
      channels: eventAvailableChannels(event).map((channel) => {
        const policy = getNotificationPolicyChannel(key, channel, tenantId, findOverride);
        const defaultEnabled = policy.override?.enabled ?? policy.defaultEnabled;
        const locked = event.mandatory === true || (policy.override?.locked ?? policy.defaultLocked);
        return {
          channel,
          available: policy.available,
          defaultEnabled,
          locked,
          enabled: locked ? defaultEnabled : (findPreference(key, channel) ?? defaultEnabled),
        };
      }),
    });
    groups.set(event.group, events);
  }
  return [...groups.entries()].map(([group, events]) => ({
    group,
    label: NOTIFICATION_EVENT_GROUP_LABELS[group],
    events,
  }));
}

export function resolveNotificationPreferenceChange(
  { eventKey, channel }: SaveNotificationPreferenceItem,
  recipientType: PersonalNotificationRecipientType,
  tenantId: number | null,
  findOverride: NotificationOverrideLookup,
): { defaultEnabled: boolean } | { error: string } {
  if (!isNotificationEventKey(eventKey)) return { error: `未知的通知事件：${eventKey}` };
  const event = getNotificationEvent(eventKey);
  if (!supportsNotificationPreference(event, recipientType))
    return { error: `「${event.label}」不适用于当前账号的通知偏好` };
  const policy = getNotificationPolicyChannel(eventKey, channel, tenantId, findOverride);
  if (!policy.available) return { error: `事件「${event.label}」不支持渠道 ${channel}` };
  if (event.mandatory) return { error: `「${event.label}」为必达通知，不可关闭` };
  if (policy.override?.locked ?? policy.defaultLocked)
    return { error: `「${event.label}」的 ${channel} 渠道已由管理员统一管理` };
  return { defaultEnabled: policy.override?.enabled ?? policy.defaultEnabled };
}
