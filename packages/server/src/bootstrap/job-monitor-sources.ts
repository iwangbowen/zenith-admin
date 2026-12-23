import { registerJobSource, type JobSourceRegistration } from '../lib/job-monitor/registry';

/** Called in every process role; repeated bootstrap calls do not duplicate declarations. */
export function registerJobSources() {
  const entries = [
    {
      key: 'scheduler-queue',
      title: '系统调度与队列',
      module: 'platform',
      order: 10,
      collect: async () => (await import('../services/tasks/system-scheduler.service')).getSchedulerRunHealth(),
      listStuck: async (limit) =>
        (await import('../services/tasks/system-scheduler.service')).listOverdueSchedulerRuns(limit),
      drillDown: { path: '/system/scheduler?tab=runs&status=running', label: '前往处理' },
    },
    {
      key: 'async-task',
      title: '异步任务（含导入）',
      module: 'tasks',
      order: 20,
      collect: async () => (await import('../services/tasks/public/monitor')).getAsyncTaskHealth(),
      listStuck: async (limit) => (await import('../services/tasks/public/monitor')).listStuckAsyncTasks(limit),
      drillDown: { path: '/system/task-center?tab=tasks&status=failed', label: '前往处理' },
    },
    {
      key: 'export-job',
      title: '数据导出',
      module: 'tasks',
      order: 30,
      collect: async () => (await import('../services/tasks/export-jobs.service')).getExportJobHealth(),
      listStuck: async (limit) => (await import('../services/tasks/export-jobs.service')).listStuckExportJobs(limit),
      drillDown: { path: '/system/export-jobs?status=failed', label: '前往处理' },
    },
    {
      key: 'cron-job',
      title: '自定义定时任务',
      module: 'platform',
      order: 40,
      collect: async () => (await import('../services/tasks/cron-jobs.service')).getCronJobHealth(),
      listStuck: async (limit) => (await import('../services/tasks/cron-jobs.service')).listStuckCronRuns(limit),
      drillDown: { path: '/system/cron-jobs?tab=dashboard', label: '前往处理' },
    },
    {
      key: 'workflow-job',
      title: '工作流作业',
      module: 'workflow',
      order: 50,
      collect: async () => (await import('../services/workflow/workflow-jobs.service')).getWorkflowJobHealth(),
      listStuck: async (limit) =>
        (await import('../services/workflow/workflow-jobs.service')).listStuckWorkflowJobs(limit),
      drillDown: { path: '/workflow/monitor?tab=jobs&status=dead', label: '前往处理' },
    },
    {
      key: 'domain-event-consumer',
      category: 'delivery',
      title: '领域事件消费者',
      module: 'platform',
      order: 55,
      collect: async () => (await import('../lib/domain-events/monitor')).getDomainEventConsumerHealth(),
      listStuck: async (limit) => (await import('../lib/domain-events/monitor')).listStuckDomainEventConsumers(limit),
      drillDown: { path: '/workflow/monitor?tab=engine', label: '前往处理' },
    },
    {
      key: 'notification-outbox',
      category: 'delivery',
      title: '通知发件箱',
      module: 'messaging',
      order: 60,
      collect: async () =>
        (await import('../services/messaging/notification-outbox.service')).getNotificationOutboxHealth(),
      listStuck: async (limit) =>
        (await import('../services/messaging/notification-outbox.service')).listStuckOutbox(limit),
    },
    {
      key: 'webhook-delivery',
      category: 'delivery',
      title: '应用 Webhook 投递',
      module: 'open-platform',
      order: 70,
      collect: async () => (await import('../services/open-platform/app-webhooks.service')).getWebhookDeliveryHealth(),
      drillDown: { path: '/open-platform/webhooks', label: '前往处理' },
    },
    {
      key: 'directory-sync',
      title: '目录同步',
      module: 'identity',
      order: 80,
      collect: async () => (await import('../services/identity/directory-sync.service')).getDirectorySyncHealth(),
      listStuck: async (limit) =>
        (await import('../services/identity/directory-sync.service')).listStuckDirectorySyncRuns(limit),
      drillDown: { path: '/system/directory-sync/logs?status=running', label: '前往处理' },
    },
    {
      key: 'db-backup',
      title: '数据库备份',
      module: 'ops',
      order: 90,
      collect: async () => (await import('../services/ops/db-admin-backups.service')).getDbBackupHealth(),
      listStuck: async (limit) => (await import('../services/ops/db-admin-backups.service')).listStuckDbBackups(limit),
      drillDown: { path: '/system/db-admin?tab=backups', label: '前往处理' },
    },
    {
      key: 'entity-watch-delivery',
      category: 'delivery',
      title: '对象关注通知',
      module: 'platform',
      order: 100,
      collect: async () => (await import('../services/platform/entity-watch-worker')).getEntityWatchDeliveryHealth(),
      listStuck: async (limit) =>
        (await import('../services/platform/entity-watch-worker')).listStuckEntityWatchEvents(limit),
    },
    {
      key: 'cms-telemetry-outbox',
      category: 'delivery',
      title: 'CMS 转化事件投递',
      module: 'cms',
      order: 110,
      collect: async () =>
        (await import('../services/cms/cms-telemetry-deliveries.service')).getCmsTelemetryOutboxHealth(),
      listStuck: async (limit) =>
        (await import('../services/cms/cms-telemetry-deliveries.service')).listStuckCmsTelemetryOutbox(limit),
    },
    {
      key: 'payment-event-outbox',
      category: 'delivery',
      title: '支付事件消费者',
      module: 'payment',
      order: 120,
      collect: async () => (await import('../services/payment/payment-events.service')).getPaymentEventHealth(),
      listStuck: async (limit) =>
        (await import('../services/payment/payment-events.service')).listStuckPaymentEvents(limit),
      drillDown: { path: '/payment/events?status=dead', label: '前往处理' },
    },
    {
      key: 'drive-rendition',
      category: 'delivery',
      totalsMode: 'stuck-only',
      title: '网盘渲染',
      module: 'drive',
      order: 130,
      collect: async () => (await import('../services/drive/drive-renditions.service')).getDriveRenditionHealth(),
      listStuck: async (limit) =>
        (await import('../services/drive/drive-renditions.service')).listStuckDriveRenditions(limit),
    },
    {
      key: 'report-delivery',
      category: 'business',
      totalsMode: 'stuck-only',
      title: '报表投递',
      module: 'report',
      order: 140,
      collect: async () => (await import('../services/report/report-delivery.service')).getReportDeliveryHealth(),
      listStuck: async (limit) =>
        (await import('../services/report/report-delivery.service')).listStuckReportDeliveryRuns(limit),
      drillDown: { path: '/report/subscriptions?tab=runs&status=failed', label: '前往处理' },
    },
    {
      key: 'report-dq',
      category: 'business',
      totalsMode: 'stuck-only',
      title: '报表数据质量',
      module: 'report',
      order: 150,
      collect: async () => (await import('../services/report/report-dq.service')).getReportDqHealth(),
      listStuck: async (limit) => (await import('../services/report/report-dq.service')).listStuckReportDqRuns(limit),
      drillDown: { path: '/report/quality?tab=runs&status=failed', label: '前往处理' },
    },
    {
      key: 'payment-recon',
      category: 'business',
      totalsMode: 'stuck-only',
      title: '支付对账',
      module: 'payment',
      order: 160,
      collect: async () =>
        (await import('../services/payment/payment-recon-job-monitor.service')).getPaymentReconHealth(),
      listStuck: async (limit) =>
        (await import('../services/payment/payment-recon-job-monitor.service')).listStuckPaymentReconRuns(limit),
      drillDown: { path: '/payment/recon', label: '前往处理' },
    },
    {
      key: 'deploy-run',
      category: 'business',
      totalsMode: 'stuck-only',
      title: '应用部署',
      module: 'ops',
      order: 170,
      collect: async () => (await import('../services/ops/deploy-job-monitor.service')).getDeployRunHealth(),
      listStuck: async (limit) =>
        (await import('../services/ops/deploy-job-monitor.service')).listStuckDeployRuns(limit),
      drillDown: { path: '/system/deploy?tab=records&status=running', label: '前往处理' },
    },
    {
      key: 'broadcast',
      category: 'business',
      totalsMode: 'stuck-only',
      title: '运营群发',
      module: 'messaging',
      order: 180,
      collect: async () => (await import('../services/messaging/broadcast-job-monitor.service')).getBroadcastHealth(),
      listStuck: async (limit) =>
        (await import('../services/messaging/broadcast-job-monitor.service')).listStuckBroadcasts(limit),
      drillDown: { path: '/system/broadcasts?status=sending', label: '前往处理' },
    },
    {
      key: 'cms-pipeline',
      category: 'business',
      totalsMode: 'stuck-only',
      title: 'CMS 构建与发布',
      module: 'cms',
      order: 190,
      collect: async () => (await import('../services/cms/cms-pipeline-job-monitor.service')).getCmsPipelineHealth(),
      listStuck: async (limit) =>
        (await import('../services/cms/cms-pipeline-job-monitor.service')).listStuckCmsPipelineJobs(limit),
      drillDown: { path: '/cms/publishing', label: '前往处理' },
    },
    {
      key: 'scheduled-dispatch',
      category: 'schedule',
      title: '到期调度扫描',
      module: 'platform',
      order: 200,
      collect: async () =>
        (await import('../services/platform/scheduled-dispatch-monitor.service')).getScheduledDispatchHealth(),
      listStuck: async (limit) =>
        (await import('../services/platform/scheduled-dispatch-monitor.service')).listStuckScheduledDispatch(limit),
      thresholds: { stuckLevel: 'warn', oldestPendingWarnSec: 180, oldestPendingCriticalSec: 900 },
    },
  ] satisfies JobSourceRegistration[];
  for (const entry of entries) registerJobSource(entry);
}
