import { config } from '../config';
import type { AppWebhookDeliveryRow } from '../db/schema';
import type { ClaimedDelivery } from '../lib/domain-events/engine';
import logger from '../lib/logger';
import {
  registerSystemLedgerWorker,
  registerSystemQueueWorker,
  declareSchedulerSupportQueue,
} from '../lib/pg-boss-scheduler';
import {
  APP_WEBHOOK_QUEUE,
  COMMAND_EFFECT_QUEUE,
  DRIVE_RENDITION_DLQ_QUEUE,
  DRIVE_RENDITION_QUEUE,
  EVENT_OUTBOX_QUEUE,
} from '../lib/pg-boss-scheduler/queue-names';
import { ASYNC_TASK_LANES, asyncTaskQueueName } from '../lib/task-center/types';
import type { ClaimedJob } from '../lib/workflow-jobs/engine';
import type { ClaimedCommandEffect } from '../lib/command-kernel/worker';
import { WORKFLOW_DELAY_JOB_QUEUE, WORKFLOW_JOB_QUEUE, WORKFLOW_OUTBOUND_JOB_QUEUE } from '../lib/workflow-jobs/types';
import type { RenditionJob } from '../services/drive/drive-renditions.service';

export function declareSchedulerQueues(): void {
  declareSchedulerSupportQueue(DRIVE_RENDITION_DLQ_QUEUE, {
    policy: 'standard',
    retryLimit: 0,
    // 死信无消费者，失败副本停留在 created 状态；保留 30 天供人工排查 / 重放
    retentionSeconds: 60 * 60 * 24 * 30,
    deleteAfterSeconds: 60 * 60 * 24 * 7,
    warningQueueSize: 200,
  });
  for (const lane of ['business', 'analytics'] as const) {
    const batchSize = 16;
    registerSystemLedgerWorker<ClaimedDelivery[]>({
      name: lane === 'business' ? EVENT_OUTBOX_QUEUE : `${EVENT_OUTBOX_QUEUE}-analytics`,
      title: lane === 'business' ? '领域事件派发' : '权威事件分析',
      module: '平台',
      description: '事务事件账本：有界认领、独立消费者回执与故障恢复',
      concurrency: lane === 'business' ? config.domainEvents.businessBatches : config.domainEvents.analyticsBatches,
      pollingIntervalMs: 1000,
      summarizeSuccessfulRuns: true,
      claim: async (available) => {
        const rows = await (
          await import('../lib/domain-events/engine')
        ).claimEventConsumers(available * batchSize, lane);
        const batches: ClaimedDelivery[][] = [];
        for (let index = 0; index < rows.length; index += batchSize) batches.push(rows.slice(index, index + batchSize));
        return batches;
      },
      execute: async (items) => (await import('../lib/domain-events/engine')).executeEventConsumerBatch(items),
      onError: (error) => logger.error('[domain-events] worker error', { error }),
    });
  }
  for (const lane of ['flow', 'outbound'] as const) {
    registerSystemLedgerWorker<ClaimedJob>({
      name: lane === 'flow' ? WORKFLOW_JOB_QUEUE : WORKFLOW_OUTBOUND_JOB_QUEUE,
      title: lane === 'flow' ? '工作流推进 Worker' : '工作流事件与外呼 Worker',
      module: '工作流',
      description: '直接领取工作流账本到期作业，通知合并唤醒，短轮询兜底。',
      concurrency: 4,
      pollingIntervalMs: 2000,
      claim: async (available) => (await import('../lib/workflow-jobs/engine')).claimDueWorkflowJobs(available, lane),
      execute: async (item) => {
        const { executeClaimedJob } = await import('../lib/workflow-jobs/engine');
        await executeClaimedJob(item);
        return `作业 ${item.job.id} 已执行`;
      },
      onError: (error) => logger.error('[workflow-jobs] ledger worker failed', error),
    });
  }
  registerSystemLedgerWorker<ClaimedJob>({
    name: WORKFLOW_DELAY_JOB_QUEUE,
    title: '工作流延时唤醒 Worker',
    module: '工作流',
    description: '按最早到期时间唤醒，通过作业账本批量领取延时节点。',
    concurrency: config.workflow.delayConcurrency,
    pollingIntervalMs: 1000,
    claim: async (available) => (await import('../lib/workflow-jobs/engine')).claimDueDelayJobs(available),
    nextDueDelayMs: async () => (await import('../lib/workflow-jobs/engine')).nextDelayJobDueMs(),
    execute: async (item) => (await import('../lib/workflow-jobs/engine')).executeClaimedJob(item),
    onError: (error) => logger.error('[workflow-jobs] delay worker failed', error),
  });
  registerSystemLedgerWorker<AppWebhookDeliveryRow>({
    name: APP_WEBHOOK_QUEUE,
    title: '应用 Webhook 投递',
    module: '开放平台',
    description: '领取持久化投递意图，执行授权复检、限流外呼和独立重试',
    concurrency: 10,
    pollingIntervalMs: 2000,
    claim: async (available) =>
      (await import('../services/open-platform/app-webhooks/worker')).claimAppWebhookWork(available),
    execute: async (item) => (await import('../services/open-platform/app-webhooks/worker')).runAppWebhookWork(item),
    onError: (error) => logger.error('[app-webhook] worker failed', { error }),
  });
  registerSystemLedgerWorker<ClaimedCommandEffect>({
    name: COMMAND_EFFECT_QUEUE,
    title: '命令副作用 Worker',
    module: '平台',
    description: '事务性领取并执行命令副作用 Outbox，按命令所属租户作用域运行并支持租约重试。',
    concurrency: 8,
    pollingIntervalMs: 1000,
    summarizeSuccessfulRuns: true,
    claim: async (available) => (await import('../lib/command-kernel')).claimDueCommandEffects(available),
    execute: async (item) => (await import('../lib/command-kernel')).executeClaimedCommandEffect(item),
    onError: (error) => logger.error('[command-kernel] effect worker failed', { error }),
  });
  registerSystemQueueWorker<RenditionJob>({
    name: DRIVE_RENDITION_QUEUE,
    title: '网盘渲染产物',
    module: '企业网盘',
    queueOptions: {
      retryLimit: 3,
      retryDelay: 30,
      expireInSeconds: 300,
      heartbeatSeconds: 60,
      retentionSeconds: 60 * 60 * 24 * 7,
      deleteAfterSeconds: 60 * 60 * 24,
      warningQueueSize: 200,
      notify: true,
      deadLetter: DRIVE_RENDITION_DLQ_QUEUE,
    },
    handler: async (item) => (await import('../services/drive/drive-renditions.service')).processDriveRendition(item),
  });
  for (const lane of ASYNC_TASK_LANES) {
    registerSystemQueueWorker<{ taskId: number; dispatchToken: string }>({
      name: asyncTaskQueueName(lane),
      title: `异步任务执行 Worker（${lane}）`,
      module: '任务中心',
      description: `消费 ${lane} 车道任务中心队列，执行业务模块注册的异步任务并维护进度、断点与心跳。`,
      handler: async ({ taskId, dispatchToken }) => {
        if (!dispatchToken) return '缺少任务派发标识，等待任务中心补投';
        const { runAsyncTask } = await import('../lib/task-center/runner');
        return runAsyncTask(taskId, dispatchToken);
      },
      queueOptions: {
        partition: true,
        retentionSeconds: 60 * 60 * 24 * 7,
        deleteAfterSeconds: 60 * 60 * 24,
        warningQueueSize: 200,
        notify: true,
      },
      localConcurrency: config.taskCenter.laneConcurrency[lane],
      groupConcurrency: config.taskCenter.laneGroupConcurrency[lane],
      burstWhenBatchFull: true,
    });
  }
}
