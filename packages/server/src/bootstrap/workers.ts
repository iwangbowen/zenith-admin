import logger from '../lib/logger';
import { runBackgroundJobModules, type BackgroundJobModule } from '../lib/background-jobs-runner';
import { recordBackgroundModule } from '../lib/health-probe-state';

/** All runtime roles register the same task types for admission and visibility. */
const MODULE_TIMEOUT_MS = 60_000;

/** 声明模块清单（严格保持既有执行顺序；动态 import 延迟到各模块 run 内，维持启动模块图加载时序） */
function backgroundJobModules(): BackgroundJobModule[] {
  return [
    // 演示任务类型需在任务中心 Worker 启动前注册
    {
      name: 'task-demo',
      run: async () => (await import('../services/tasks/task-demo-handlers')).registerTaskDemoHandlers(),
    },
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
    {
      name: 'cms-tasks',
      run: async () => (await import('../services/cms/cms-tasks')).registerCmsTaskHandlers(),
    },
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
      // 审批单终态归档件（PDF 存证）生成
      name: 'workflow-print-archive',
      run: async () => {
        const { registerWorkflowPrintArchiveWorker } = await import('../services/workflow/workflow-print-archive');
        await registerWorkflowPrintArchiveWorker();
      },
    },
    {
      name: 'report-datasource',
      run: async () =>
        (await import('../services/report/report-datasource-tasks')).registerReportDatasourceTaskHandlers(),
    },
    {
      name: 'report-dataset',
      run: async () => (await import('../services/report/report-dataset-tasks')).registerReportDatasetTaskHandlers(),
    },
    {
      name: 'report-delivery',
      run: async () => (await import('../services/report/report-delivery-tasks')).registerReportDeliveryTaskHandlers(),
    },
    {
      name: 'report-dq',
      run: async () => (await import('../services/report/report-dq-tasks')).registerReportDqTaskHandlers(),
    },
    {
      name: 'report-sla',
      run: async () => (await import('../services/report/report-sla-tasks')).registerReportSlaTaskHandlers(),
    },
    {
      name: 'report-fill',
      run: async () => (await import('../services/report/report-fill-task.service')).registerReportFillTasks(),
    },
    {
      name: 'analytics-tasks',
      run: async () => (await import('../services/analytics/analytics-tasks')).registerAnalyticsTaskHandlers(),
    },
    {
      name: 'export-job-worker',
      run: async () => {
        const { registerExportJobWorker } = await import('../services/tasks/export-jobs.service');
        await registerExportJobWorker();
      },
    },
  ].map((module) => ({ ...module, critical: true }));
}

/** Declare task types, queues and schedules without connecting to the scheduler or starting execution. */
export async function declareTaskHandlers(): Promise<void> {
  const outcome = await runBackgroundJobModules(backgroundJobModules(), {
    timeoutMs: MODULE_TIMEOUT_MS,
    retries: 0,
    onResult: (result) => {
      recordBackgroundModule(result);
      if (!result.ok) {
        logger.error(
          `后台作业声明模块失败：${result.name}（critical=${result.critical} attempts=${result.attempts}）`,
          result.error,
        );
      } else if (result.attempts > 1) {
        // 首次失败、重试恢复：健康状态最终为 ok，但启动异常仍需留痕
        logger.warn(`后台作业声明模块重试后成功：${result.name}（attempts=${result.attempts}）`);
      }
    },
  });
  if (!outcome.ok) throw new Error('后台作业声明失败：' + outcome.criticalFailure);
}
