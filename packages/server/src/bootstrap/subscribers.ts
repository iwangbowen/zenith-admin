/**
 * 事件总线订阅者注册（工作流 / 支付 / CMS / 分析）。
 *
 * 这些订阅者把领域事件接到 WS 推送、通知、聊天、账本、手续费、分账等下游。
 * delay/trigger/external/webhook 由 workflow_jobs 作业处理。
 *
 * 发布时会写入消费者回执，整个目录必须在接入前成功装配。
 */
import { recordBackgroundModule } from '../lib/health-probe-state';
import { registerQuotaNotificationConsumer } from '../services/open-platform/open-quota-alerts.service';
import { registerOpenEventConsumer } from '../services/open-platform/open-events.service';
import { registerWorkflowEventConsumers } from '../services/workflow/workflow-event-consumers';
import { registerIdentityEventConsumers } from '../services/identity/identity-event-consumers';
import { initNotificationAdapters } from '../lib/notification/adapters';
import { initPaymentAdapters } from '../lib/payment';
import { registerChatWorkflowSubscriber } from '../lib/workflow-subscribers/chat';
import { registerNodeListenersSubscriber } from '../lib/workflow-subscribers/node-listeners';
import { registerNotificationWorkflowSubscriber } from '../lib/workflow-subscribers/notification';
import { registerWsWorkflowSubscriber } from '../lib/workflow-subscribers/ws';
import { registerAnalyticsServerEventSubscribers } from '../services/analytics/analytics-server-event-subscribers';
import { registerBizLeaveSubscribers } from '../services/biz-demo/biz-leave-subscribers';
import { registerCmsWorkflowSubscribers } from '../services/cms/cms-workflow.service';
import { registerCmsFeedbackWorkflowSubscribers } from '../services/cms/cms-feedback-workflow.service';
import { registerReconAdjustmentSubscribers } from '../services/payment/payment-recon-adjustment.service';
import { registerPaymentEventConsumers } from '../services/payment/payment-event-consumers';
import { registerMarketingRewardConsumer } from '../services/marketing/marketing-rewards.service';
import { registerWorkflowPrintArchiveSubscriber } from '../services/workflow/workflow-print-archive';

interface SubscriberStep {
  name: string;
  run: () => void;
}

const STEPS: SubscriberStep[] = [
  { name: 'open-event-consumer', run: registerOpenEventConsumer },
  { name: 'open-quota-notification-consumer', run: registerQuotaNotificationConsumer },
  { name: 'payment-event-consumers', run: registerPaymentEventConsumers },
  { name: 'marketing-reward-consumer', run: registerMarketingRewardConsumer },
  { name: 'workflow-event-consumers', run: registerWorkflowEventConsumers },
  { name: 'identity-event-consumers', run: registerIdentityEventConsumers },
  { name: 'notification-adapters', run: initNotificationAdapters },
  { name: 'workflow-ws-subscriber', run: registerWsWorkflowSubscriber },
  { name: 'workflow-node-listeners', run: registerNodeListenersSubscriber },
  { name: 'workflow-notification-subscriber', run: registerNotificationWorkflowSubscriber },
  { name: 'workflow-chat-subscriber', run: registerChatWorkflowSubscriber },
  // 流程终态 → 投递审批单归档件生成作业
  { name: 'workflow-print-archive-subscriber', run: registerWorkflowPrintArchiveSubscriber },
  { name: 'payment-adapters', run: initPaymentAdapters },
  { name: 'biz-leave-subscribers', run: registerBizLeaveSubscribers },
  // CMS 内容工作流审核（通过→发布+静态化，驳回/撤回→回写状态）
  { name: 'cms-workflow-subscribers', run: registerCmsWorkflowSubscribers },
  { name: 'cms-feedback-workflow-subscribers', run: registerCmsFeedbackWorkflowSubscribers },
  { name: 'payment-recon-adjustment-subscribers', run: registerReconAdjustmentSubscribers },
  { name: 'analytics-server-event-subscribers', run: registerAnalyticsServerEventSubscribers },
];

export function registerEventSubscribers(): void {
  for (const step of STEPS) {
    try {
      step.run();
      recordBackgroundModule({ name: 'subscriber:' + step.name, critical: true, ok: true, attempts: 1 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recordBackgroundModule({
        name: 'subscriber:' + step.name,
        critical: true,
        ok: false,
        attempts: 1,
        error: message,
      });
      throw new Error('事件消费者目录注册失败：' + step.name, { cause: error });
    }
  }
}
