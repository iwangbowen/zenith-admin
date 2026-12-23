import type { NotificationChannel, NotificationEventGroup } from './constants';
import {
  defineNotificationEvents,
  type NotificationEventDef,
  type PersonalNotificationRecipientType,
} from './notification-event-types';
import { driveNotificationEvents } from './notification-events-drive';
import { knowledgeNotificationEvents } from './notification-events-knowledge';
import { openPlatformNotificationEvents } from './notification-events-open';
import { opsNotificationEvents } from './notification-events-ops';
import { workflowNotificationEvents } from './notification-events-workflow';

export const NOTIFICATION_EVENTS = defineNotificationEvents({
  ...knowledgeNotificationEvents,
  ...workflowNotificationEvents,
  ...opsNotificationEvents,
  ...openPlatformNotificationEvents,
  ...driveNotificationEvents,
});

export type NotificationEventKey = keyof typeof NOTIFICATION_EVENTS;

/** 事件对应的变量形状；`notify()` 用它约束调用方传参。 */
export type NotificationEventVars<K extends NotificationEventKey> = (typeof NOTIFICATION_EVENTS)[K]['vars'];

export const NOTIFICATION_EVENT_KEYS = Object.keys(NOTIFICATION_EVENTS) as NotificationEventKey[];

export function getNotificationEvent(key: NotificationEventKey): NotificationEventDef {
  return NOTIFICATION_EVENTS[key];
}

/** 收件箱业务范围复用目录分组，不按消息标题、来源或链接猜测归属。 */
export function notificationEventKeysInGroup(group: NotificationEventGroup): NotificationEventKey[] {
  return NOTIFICATION_EVENT_KEYS.filter((key) => NOTIFICATION_EVENTS[key].group === group);
}

export function isNotificationEventKey(key: string): key is NotificationEventKey {
  return Object.hasOwn(NOTIFICATION_EVENTS, key);
}

/**
 * 事件在偏好矩阵中可展示的渠道列。
 * 省略 `availableChannels` 时退回 `defaultChannels`，保证矩阵里不会出现无法送达的勾选项。
 */
export function eventAvailableChannels(def: NotificationEventDef): readonly NotificationChannel[] {
  return def.availableChannels ?? def.defaultChannels;
}

export function supportsNotificationPreference(
  def: NotificationEventDef,
  recipientType: PersonalNotificationRecipientType,
): boolean {
  return !def.hidden && (def.preferenceRecipientTypes?.includes(recipientType) ?? true);
}
