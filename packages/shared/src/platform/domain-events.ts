import * as z from 'zod';
import type { Permission } from '../core/permissions';
import { PAYMENT_DISPUTE_STATUSES, PAYMENT_RISK_ACTIONS, PAYMENT_RISK_REVIEW_STATUSES } from '../payment/constants';
import { ASYNC_TASK_TERMINAL_STATUSES } from '../tasks/constants';
import { IOT_ALARM_LEVELS, IOT_ALARM_STATUSES } from '../iot/constants';

const paymentSummary = z.object({
  orderNo: z.string().max(64),
  amount: z.number().int().nonnegative(),
  currency: z.string().max(8),
});
const refundSummary = paymentSummary.extend({
  refundNo: z.string().max(64),
  refundAmount: z.number().int().nonnegative(),
});
const riskReviewSummary = z.object({ reviewNo: z.string().max(64), status: z.enum(PAYMENT_RISK_REVIEW_STATUSES) });
const disputeSummary = z.object({ disputeNo: z.string().max(64), status: z.enum(PAYMENT_DISPUTE_STATUSES) });
const workflowInstanceSummary = z.object({ instanceId: z.number().int().positive(), status: z.string().max(32) });
const workflowReadPermissions = [
  'workflow:instance:list',
  'workflow:task:handle',
  'workflow:instance:monitor',
] as const;
const taskTerminalSummary = z.object({
  taskType: z.string().max(96),
  status: z.enum(ASYNC_TASK_TERMINAL_STATUSES),
  attempt: z.number().int().nonnegative(),
});
const notificationResultSummary = z.object({
  eventKey: z.string().max(128),
  status: z.enum(['done', 'failed']),
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  deferred: z.number().int().nonnegative(),
  suppressed: z.number().int().nonnegative(),
});
const iotAlarmSummary = z.object({
  status: z.enum(IOT_ALARM_STATUSES),
  level: z.enum(IOT_ALARM_LEVELS),
  ruleName: z.string().max(128),
});

/** Safe timeline summaries only: provider payloads, addresses and form/comment bodies never enter this catalog. */
export const DOMAIN_EVENT_CATALOG = {
  'member.growth.changed': {
    permission: 'member:member:list',
    summarySchema: z.object({
      reason: z.enum(['checkin', 'makeup', 'admin']),
      growthBefore: z.int().nonnegative(),
      growthAfter: z.int().nonnegative(),
      levelBefore: z.int().positive().nullable(),
      levelAfter: z.int().positive().nullable(),
    }),
  },
  'payment.succeeded': { permission: 'payment:order:list', summarySchema: paymentSummary },
  'payment.closed': { permission: 'payment:order:list', summarySchema: paymentSummary },
  'payment.failed': { permission: 'payment:order:list', summarySchema: paymentSummary },
  'refund.succeeded': { permission: 'payment:refund:list', summarySchema: refundSummary },
  'refund.failed': { permission: 'payment:refund:list', summarySchema: refundSummary },
  'payment.risk.hit': {
    permission: 'payment:risk:list',
    summarySchema: z.object({ action: z.enum(PAYMENT_RISK_ACTIONS) }),
  },
  'payment.risk.review.created': { permission: 'payment:risk:review', summarySchema: riskReviewSummary },
  'payment.risk.review.decided': { permission: 'payment:risk:review', summarySchema: riskReviewSummary },
  'payment.dispute.replied': { permission: 'payment:dispute:list', summarySchema: disputeSummary },
  'payment.dispute.resolved': { permission: 'payment:dispute:list', summarySchema: disputeSummary },
  'payment.dispute.refund-requested': { permission: 'payment:dispute:list', summarySchema: disputeSummary },
  'payment.dispute.refunded': { permission: 'payment:dispute:list', summarySchema: disputeSummary },
  'payment.dispute.refund-failed': { permission: 'payment:dispute:list', summarySchema: disputeSummary },
  'workflow.instance.created': { permission: workflowReadPermissions, summarySchema: workflowInstanceSummary },
  'workflow.instance.approved': { permission: workflowReadPermissions, summarySchema: workflowInstanceSummary },
  'workflow.instance.rejected': { permission: workflowReadPermissions, summarySchema: workflowInstanceSummary },
  'workflow.instance.withdrawn': { permission: workflowReadPermissions, summarySchema: workflowInstanceSummary },
  'workflow.instance.returned': { permission: workflowReadPermissions, summarySchema: workflowInstanceSummary },
  'workflow.task.changed': {
    permission: workflowReadPermissions,
    summarySchema: z.object({ action: z.string().max(48), status: z.string().max(32) }),
  },
  'messaging.notification.queued': {
    permission: 'system:notify-policy:list',
    summarySchema: z.object({ eventKey: z.string().max(128) }),
  },
  'tasks.async-task.created': {
    permission: 'system:async-task:list',
    summarySchema: z.object({ taskType: z.string().max(96) }),
  },
  'tasks.async-task.succeeded': { permission: 'system:async-task:list', summarySchema: taskTerminalSummary },
  'tasks.async-task.failed': { permission: 'system:async-task:list', summarySchema: taskTerminalSummary },
  'tasks.async-task.cancelled': { permission: 'system:async-task:list', summarySchema: taskTerminalSummary },
  'messaging.notification.dispatched': {
    permission: 'system:notify-policy:list',
    summarySchema: notificationResultSummary,
  },
  'messaging.notification.failed': {
    permission: 'system:notify-policy:list',
    summarySchema: notificationResultSummary,
  },
  'iot.alarm.triggered': { permission: 'iot:alarm:list', summarySchema: iotAlarmSummary },
  'iot.alarm.acknowledged': { permission: 'iot:alarm:list', summarySchema: iotAlarmSummary },
  'iot.alarm.resolved': { permission: 'iot:alarm:list', summarySchema: iotAlarmSummary },
} as const satisfies Record<
  string,
  { permission: Permission | readonly Permission[]; summarySchema: z.ZodType<Record<string, unknown>> }
>;

export type DomainEventType = keyof typeof DOMAIN_EVENT_CATALOG;
export type DomainEventPayload<K extends DomainEventType> = z.input<(typeof DOMAIN_EVENT_CATALOG)[K]['summarySchema']>;

/** 时间线事件标签与筛选项见 `./entity-timeline-events`（纯数据模块，供延迟加载的关联运行时在顶层直接读取）。 */

/** Unknown event types are not discoverable; callers must also authorize the event source object. */
export function getDomainEventDefinition(eventType: string) {
  return Object.prototype.hasOwnProperty.call(DOMAIN_EVENT_CATALOG, eventType)
    ? DOMAIN_EVENT_CATALOG[eventType as DomainEventType]
    : undefined;
}

/** Apply the same allowlist at write and read boundaries; unknown fields are stripped by Zod. */
export function parseDomainEventSummary(eventType: DomainEventType, payload: unknown): Record<string, unknown> {
  const definition = getDomainEventDefinition(eventType);
  if (!definition) throw new Error(`Unknown domain event type: ${eventType}`);
  return definition.summarySchema.parse(payload);
}
