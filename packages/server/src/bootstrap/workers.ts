/**
 * 后台作业声明清单（所有角色一致）。
 *
 * 这里的每一项都是「声明」：把任务类型、系统队列、系统周期任务登记到注册表、落库默认策略、
 * 建好 pg-boss 队列与 schedule。api 角色也必须完整声明——它要校验提交的任务类型、投递作业、
 * 在后台改任务启停、展示执行概览。是否真正 work() / 跟随 cron 领取，由 lib/pg-boss-scheduler.ts
 * 内部按 config.roles 门控，本文件与各业务模块的 register* 不感知角色。
 *
 * 按域隔离（② Phase 1A）：经 lib/background-jobs-runner.ts 逐模块执行——
 * critical 模块（pg-boss 初始化、领域事件 worker、任务中心/系统周期任务）失败立即中止并返回 false
 * （调用方不再封印注册表/激活执行）；非 critical 模块失败只记录、继续其余模块并重试一轮，
 * 不再像旧整块 try/catch 那样让某个域的失败吞掉后续全部声明。
 * 每模块结果登记到 health-probe-state 并进 /api/health 的 backgroundJobs 检查，残余失败可见可审计。
 * 与角色绑定的启动步骤不在此：终端会话持久化见 run-api.ts，孤儿对账 / 启动期补齐见 run-worker.ts。
 */
import logger from '../lib/logger';
import { runBackgroundJobModules, type BackgroundJobModule } from '../lib/background-jobs-runner';
import { recordBackgroundModule } from '../lib/health-probe-state';
import { initCronScheduler } from '../lib/pg-boss-scheduler';
import { registerTaskDemoHandlers } from '../services/tasks/task-demo-handlers';
import { registerAnalyticsTaskHandlers } from '../services/analytics/analytics-tasks';
import { registerCmsTaskHandlers } from '../services/cms/cms-tasks';
import { registerReportDatasetTaskHandlers } from '../services/report/report-dataset-tasks';
import { registerReportDatasourceTaskHandlers } from '../services/report/report-datasource-tasks';
import { registerReportDeliveryTaskHandlers } from '../services/report/report-delivery-tasks';
import { registerReportDqTaskHandlers } from '../services/report/report-dq-tasks';
import { registerReportFillTasks } from '../services/report/report-fill-task.service';
import { registerReportSlaTaskHandlers } from '../services/report/report-sla-tasks';

const MODULE_TIMEOUT_MS = 60_000;

/** 声明模块清单（严格保持既有执行顺序；动态 import 延迟到各模块 run 内，维持启动模块图加载时序） */
function backgroundJobModules(): BackgroundJobModule[] {
  return [
    // pg-boss 首次建 schema / BAM 迁移在慢库上可能超过 60s，不设声明超时（失败本质仍是启动失败）
    { name: 'pg-boss-init', critical: true, timeoutMs: 0, run: async () => { await initCronScheduler(); } },
    {
      name: 'domain-event-worker',
      critical: true,
      run: async () => {
        const { registerDomainEventWorker } = await import('../lib/domain-events');
        await registerDomainEventWorker();
      },
    },
    {
      name: 'app-webhook-worker',
      run: async () => {
        const { registerAppWebhookWorker } = await import('../services/open-platform/app-webhooks.service');
        await registerAppWebhookWorker();
      },
    },
    // 演示任务类型需在任务中心 Worker 启动前注册
    { name: 'task-demo', run: () => registerTaskDemoHandlers() },
    {
      name: 'payment-recon-tasks',
      run: async () => {
        const { registerPaymentReconTaskHandlers } = await import('../services/payment/payment-recon-tasks');
        registerPaymentReconTaskHandlers();
      },
    },
    {
      // 通讯录同步 / 差异预览
      name: 'directory-sync',
      run: async () => {
        const { registerDirectorySyncTaskHandlers } = await import('../services/identity/directory-sync-engine');
        registerDirectorySyncTaskHandlers();
      },
    },
    {
      // 文件压缩 / 解压（节点亲和：只在提交它的进程执行）
      name: 'terminal-files',
      run: async () => {
        const { registerTerminalFileTaskHandlers } = await import('../services/ops/terminal-file-tasks');
        registerTerminalFileTaskHandlers();
      },
    },
    {
      // 日志文件批量打包下载（节点亲和：日志目录在本机）
      name: 'log-files',
      run: async () => {
        const { registerLogFileTaskHandlers } = await import('../services/ops/log-files-download.service');
        registerLogFileTaskHandlers();
      },
    },
    {
      // db-admin 表数据批量导入（预检 / 整批事务 / 跳过重复）
      name: 'db-admin-import',
      run: async () => {
        const { registerDbAdminImportTaskHandler } = await import('../services/ops/table-import');
        registerDbAdminImportTaskHandler();
      },
    },
    {
      // 应用部署：制品推送到主机并切换版本（含回滚 / 重启）
      name: 'deploy',
      run: async () => {
        const { registerDeployTaskHandlers } = await import('../services/ops/deploy-engine.service');
        registerDeployTaskHandlers();
      },
    },
    // CMS 全站静态化 / 检索索引重建 / 死链检测
    { name: 'cms-tasks', run: () => registerCmsTaskHandlers() },
    {
      name: 'cms-media',
      run: async () => {
        const { registerCmsMediaTaskHandlers } = await import('../services/cms/cms-media-tasks');
        registerCmsMediaTaskHandlers();
      },
    },
    {
      // 运营群发分批派发
      name: 'broadcast',
      run: async () => {
        const { registerBroadcastTaskHandlers } = await import('../services/messaging/broadcast-tasks');
        registerBroadcastTaskHandlers();
      },
    },
    {
      // IoT 批量指令 / 批量期望属性
      name: 'iot-batch',
      run: async () => {
        const { registerIotBatchTaskHandlers } = await import('../services/iot/iot-batch-tasks');
        registerIotBatchTaskHandlers();
      },
    },
    {
      // 企业网盘打包下载 / 批量复制 / 容量重算 / 索引补建 / 回收站清理
      name: 'drive-tasks',
      run: async () => {
        const { registerDriveTaskHandlers } = await import('../services/drive/drive-tasks.service');
        registerDriveTaskHandlers();
      },
    },
    {
      // 网盘缩略图 / 正文抽取等渲染产物队列
      name: 'drive-renditions',
      run: async () => {
        const { registerDriveRenditionWorker } = await import('../services/drive/drive-renditions.service');
        await registerDriveRenditionWorker();
      },
    },
    {
      // 网盘动态 / 外链访问日志月分区滚动预建
      name: 'drive-partitions',
      run: async () => {
        const { registerDrivePartitionJob } = await import('../services/drive/drive-partitions.service');
        await registerDrivePartitionJob();
      },
    },
    {
      // 托管文件孤儿对象延迟回收
      name: 'managed-file-gc',
      run: async () => {
        const { registerManagedFileGcJob } = await import('../services/files/file-gc.service');
        await registerManagedFileGcJob();
      },
    },
    {
      name: 'drive-collaboration',
      run: async () => {
        const { registerDriveCollaborationJob } = await import('../services/drive/drive-collaboration.service');
        await registerDriveCollaborationJob();
      },
    },
    {
      // 网盘外链 / 临时授权到期提醒
      name: 'drive-expiry-reminders',
      run: async () => {
        const { registerDriveExpiryReminderJob } = await import('../services/drive/drive-reminders.service');
        await registerDriveExpiryReminderJob();
      },
    },
    {
      // 网盘异常行为告警（批量下载 / 外链爆破）
      name: 'drive-security-alerts',
      run: async () => {
        const { registerDriveSecurityAlertJob } = await import('../services/drive/drive-security-alerts.service');
        await registerDriveSecurityAlertJob();
      },
    },
    {
      // 审批单终态归档件（PDF 存证）生成
      name: 'workflow-print-archive',
      run: async () => {
        const { registerWorkflowPrintArchiveWorker } = await import('../services/workflow/workflow-print-archive');
        await registerWorkflowPrintArchiveWorker();
      },
    },
    {
      // CMS 检索自定义词典（DB → jieba）：内容保存（api）与索引重建（worker）都要分词
      name: 'cms-search-dict',
      run: async () => {
        const { reloadCmsSearchDict } = await import('../services/cms/cms-search.service');
        await reloadCmsSearchDict();
      },
    },
    { name: 'report-datasource', run: () => registerReportDatasourceTaskHandlers() },
    { name: 'report-dataset', run: () => registerReportDatasetTaskHandlers() },
    { name: 'report-delivery', run: () => registerReportDeliveryTaskHandlers() },
    { name: 'report-dq', run: () => registerReportDqTaskHandlers() },
    { name: 'report-sla', run: () => registerReportSlaTaskHandlers() },
    { name: 'report-fill', run: () => registerReportFillTasks() },
    { name: 'analytics-tasks', run: () => registerAnalyticsTaskHandlers() },
    {
      name: 'export-job-worker',
      run: async () => {
        const { registerExportJobWorker } = await import('../services/tasks/export-jobs.service');
        await registerExportJobWorker();
      },
    },
    {
      // 任务中心 / 工作流作业 worker 与全部系统周期任务都在此注册：
      // 若按非 critical 放行，进程会在没有任务中心 worker 的情况下被标记 ready，
      // 且 worker 角色的 purgeOrphanSystemTasks 会把本次未注册的 schedule 当作「代码已移除」清掉。
      // 这是核心运行时而非单个业务域，失败必须中止声明。
      name: 'system-tasks',
      critical: true,
      // 约 50 个周期任务 × 多次 DB 往返，慢库上可超过默认 60s，给 180s
      timeoutMs: 180_000,
      run: async () => {
        const { registerSystemTasks } = await import('./system-tasks');
        await registerSystemTasks();
      },
    },
  ];
}

/** 启动 pg-boss 并完成全部后台作业声明；返回是否成功（无 critical 失败即 true，残余失败见健康端点） */
export async function declareBackgroundJobs(): Promise<boolean> {
  const outcome = await runBackgroundJobModules(backgroundJobModules(), {
    timeoutMs: MODULE_TIMEOUT_MS,
    retries: 1,
    onResult: (result) => {
      recordBackgroundModule(result);
      if (!result.ok) {
        logger.error(`后台作业声明模块失败：${result.name}（critical=${result.critical} attempts=${result.attempts}）`, result.error);
      } else if (result.attempts > 1) {
        // 首次失败、重试恢复：健康状态最终为 ok，但启动异常仍需留痕
        logger.warn(`后台作业声明模块重试后成功：${result.name}（attempts=${result.attempts}）`);
      }
    },
  });
  if (!outcome.ok) {
    logger.error(`后台作业声明中止：critical 模块 ${outcome.criticalFailure} 失败，后续模块未执行`);
    return false;
  }
  const failed = outcome.results.filter((r) => !r.ok);
  if (failed.length) {
    logger.warn(`后台作业声明完成但存在残余失败（不阻断启动）：${failed.map((r) => r.name).join(', ')}`);
  }
  return true;
}
