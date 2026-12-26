/**
 * 服务启动编排。
 *
 * 本文件只负责"把进程按角色跑起来"：校验密钥与角色 → 遥测初始化 → 公共运行时（失效总线、采样器）→
 * 完成共同声明 → 验证投递面 → 按 ZENITH_ROLES 启动接入与执行 → 优雅停机。
 *
 * 角色（config.roles）：
 * - api：监听业务端口、承载 WS、订阅跨进程推送；pg-boss 只投递不执行（见 bootstrap/run-api.ts）
 * - worker：执行任务中心 / cron / 系统作业；纯 worker 只暴露健康端口（见 bootstrap/run-worker.ts）
 * - 两者同时（缺省仅限开发；生产用 ZENITH_ROLES=all 显式声明）= 单机全量进程
 * 声明（注册表 / 队列 / schedule）对所有角色一致，见 bootstrap/workers.ts；应用装配在 src/app.ts 的 createApp()。
 */
// ⚠ 必须是第一条 import：本模块只依赖 Node 内置模块并在 import 时自装
// uncaughtException / unhandledRejection 兜底，后续模块图（config / 路由 / 服务）
// 在加载阶段抛错同样会被兜住。详见 lib/fatal-handlers.ts。
import { isFatalShutdownInProgress } from './lib/fatal-handlers';
// ⚠ 必须是第二条 import：@hono/zod-openapi 在加载时把 .openapi() 补丁到 ZodType 原型，
// 而 zod v4 实例只在构造时拷贝原型方法。@zenith/shared 的契约 schema 在各自模块加载时构造，
// 必须晚于此补丁，lib/openapi-schemas 与路由层对它们调 .openapi(...) 才成立。
import '@hono/zod-openapi';
// 在业务模块图加载前安装原生 console 采集；环境配置校验失败仍由原始 stderr 兜底。
import logger from './lib/logger';
import './services/open-platform/oidc-logout.service';
import { validateSettingsRegistry } from '@zenith/shared/settings';
import type { ApiRoleHandle } from './bootstrap/run-api';
import type { WorkerRoleHandle } from './bootstrap/run-worker';
import { withTimeout } from './bootstrap/shutdown';
import { listTaskHandlers, sealTaskHandlerRegistry } from './lib/task-center/registry';
import { computeRegistryDigest, setRegistryDigest } from './lib/registry-digest';
import { assertRuntimeLogOptions, assertRuntimeRoles, assertRuntimeSecrets, config } from './config';
import { assertDbConnectionBudget } from './lib/db-budget';
import { closeDb } from './db';
import { withSystemDbScope } from './db/scope';
import { startErrorReporter, stopErrorReporter } from './lib/error-tracking/reporter';
import { startInvalidationBus } from './lib/invalidation-bus';
import { metricsSampler } from './lib/metrics-sampler';
import { logPdfFontStatus } from './lib/pdf-font';
import { closeRedis } from './lib/redis';
import { initTelemetry, shutdownTelemetry } from './lib/telemetry';
import { sealEventConsumerRegistry } from './lib/domain-events/registry';
import { registerErrorAlertListener } from './bootstrap/error-alert-listener';
import { getBackgroundModuleHealth, markApplicationStartupReady } from './lib/health-probe-state';

// 密钥不合规（非开发环境缺失 JWT_SECRET / FIELD_ENCRYPTION_KEY 或仍是默认值）时在开始监听前终止
assertRuntimeSecrets(logger);
// 非开发环境必须显式声明进程角色，避免 api 集群里的副本静默以全量模式执行后台作业
assertRuntimeRoles(logger);
// 日志类跨字段自检：LOG_SQL=true 而级别高于 debug 时不输出，属静默无效，启动即提醒
assertRuntimeLogOptions(logger);
// 单进程连接预算对照 PG_MAX_CONNECTIONS：非开发环境超限拒绝启动（多副本还需乘副本数核对）
assertDbConnectionBudget(logger);

// 运行时设置注册表自检：默认文档不可解析 / 字段命名越界 / 路径冲突都在监听前终止，而不是留到首个请求抛错
{
  const registryErrors = validateSettingsRegistry();
  if (registryErrors.length > 0) {
    logger.error(`[settings] 注册表自检失败，服务不会启动：\n${registryErrors.map((e) => `  - ${e}`).join('\n')}`);
    process.exit(1);
  }
}

await initTelemetry();
logger.info(`Process roles: ${config.roles.label}${config.roles.explicit ? '' : ' (default)'}`);

// ─── 公共运行时（所有角色）────────────────────────────────────────────────────
// 指标采集副作用（不属于 app 装配，故不放进 createApp）：
// 监控页轻量采样器 + DB/Redis 时序指标（连接数 / 内存 / 命中率）；worker 的 /metrics 同样读它
metricsSampler.start();
void import('./services/platform/monitor.service').then((m) => m.registerMonitorExtCollector()).catch(() => {});

// PDF 导出字体自检（api 同步导出 / worker 异步导出都会用到）：记录选用的字体（全量 / 子集 / 自定义），缺失只告警，不阻断启动
logPdfFontStatus(logger);

// 跨实例缓存失效总线（PG LISTEN/NOTIFY）：只能在进程入口启动一次；失败进入降级、定时重试，不阻断服务。
// 两种角色都需要——worker 的设置 / 脱敏策略 / 鉴权缓存同样要跟随变更
void startInvalidationBus();

// 异常日志采集器（所有角色）：接管 logger.error / fatal 兜底网并定时批量落库；
// 落库后的告警评估由 analytics 域注册监听，lib 不反向依赖 service
startErrorReporter();
registerErrorAlertListener();

let apiRole: ApiRoleHandle | null = null;
let workerRole: WorkerRoleHandle | null = null;

// ─── 优雅停机 ───────────────────────────────────────────────────────────────
let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down gracefully...`);
  // 硬闸：无论清理卡在哪一步，超时后强制退出（api 15s 断连接即可；纯 worker 缺省 120s 排空在飞作业）。
  // 清理超时必须终止进程，避免监听已关闭却一直不退出，导致 tsx watch 无法重启。
  setTimeout(() => {
    logger.error(`Graceful shutdown deadline (${config.shutdownGraceMs}ms) exceeded, forcing exit`);
    process.exit(1);
  }, config.shutdownGraceMs).unref();
  try {
    // 先停接入：不再接受新请求 / 新连接 / 新推送
    if (apiRole) await apiRole.stopIngress();
    if (workerRole) await workerRole.stopIngress();
    metricsSampler.stop();
    // flush OTel span 缓冲：BatchSpanProcessor 按批发送（默认 ~5s 一批），不 flush 则每次停机
    // 固定丢失最后一批未导出的 span。放在清理链前部：监听已关闭、span 已完整，且导出走
    // 独立 HTTP 出口，不依赖后续 DB/Redis；未启用 OTel 时为 no-op
    await withTimeout('shutdownTelemetry', shutdownTelemetry(), config.otel.shutdownTimeoutMs);
    // 异常日志缓冲写完（带 3s 上限）：停机瞬间的失败最值得留下
    await stopErrorReporter(3_000);
    // pg-boss：worker 等在飞作业收尾（预算 = 硬闸留出 10s 给后续步骤，并传入 pg-boss 的 graceful timeout），
    // api 的 send-only 实例没有在飞作业，即时关闭
    const drainBudgetMs = Math.max(config.shutdownGraceMs - 10_000, 5_000);
    const { stopAllJobs } = await import('./lib/pg-boss-scheduler');
    await withTimeout('stopAllJobs', stopAllJobs(drainBudgetMs - 1_000), drainBudgetMs);
    if (apiRole) await apiRole.drainRuntime();
    await withTimeout('closeDb', closeDb(), 5_000);
    await withTimeout('closeRedis', closeRedis(), 5_000);
    logger.info('Server shutdown complete');
  } catch (err) {
    logger.error('Error during shutdown', err);
  } finally {
    process.exit(0);
  }
}

// 重复收到信号（如连续 Ctrl+C）或 fatal 兜底处理期间收到信号时立即强退，
// 不进入优雅停机路径——fatal 与 graceful 两条清理链并发会互相踩踏
process.on('SIGINT', () => {
  if (shuttingDown || isFatalShutdownInProgress()) process.exit(130);
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  if (shuttingDown || isFatalShutdownInProgress()) process.exit(143);
  void shutdown('SIGTERM');
});

const startupStarted = performance.now();
const [
  { declareApplicationCatalogs },
  { registerEventSubscribers },
  { declareTaskHandlers },
  scheduler,
  apiRuntime,
  workerRuntime,
  { declareSchedulerQueues },
  { declareSystemTasks },
] = await Promise.all([
  import('./bootstrap/catalogs'),
  import('./bootstrap/subscribers'),
  import('./bootstrap/workers'),
  import('./lib/pg-boss-scheduler'),
  config.roles.api ? import('./bootstrap/run-api') : null,
  config.roles.worker ? import('./bootstrap/run-worker') : null,
  import('./bootstrap/scheduler-queues'),
  import('./bootstrap/system-tasks'),
  import('./bootstrap/entity-relations').then((module) => module.declareEntityRelations()),
  import('./lib/workflow-jobs/handlers/automation-action'),
]);

// A publisher materializes immutable consumer receipts in the source transaction.
await withSystemDbScope('startup:subscribers', async () => {
  declareApplicationCatalogs();
  registerEventSubscribers();
  sealEventConsumerRegistry();
  if (workerRuntime) workerRole = await workerRuntime.startWorkerRole();
});

await withSystemDbScope('startup', async () => {
  declareSchedulerQueues();
  declareSystemTasks();
  await Promise.all([declareTaskHandlers(), scheduler.connectScheduler()]);
  sealTaskHandlerRegistry();
  await scheduler.prepareSchedulerCatalog();

  const digestModules = getBackgroundModuleHealth();
  setRegistryDigest(
    computeRegistryDigest({
      version: config.otel.serviceVersion,
      modules: digestModules,
      taskTypes: listTaskHandlers().map((handler) => handler.taskType),
    }),
    digestModules.map((module) => module.name),
  );

  const { startNodeTaskWorker } = await import('./lib/task-center/runner');
  await startNodeTaskWorker();
  if (workerRuntime) await workerRuntime.prepareWorkflowJobHandlers();
  await scheduler.bindSchedulerWorkers();

  const { heartbeatSystemSchedulerNode, startSchedulerHeartbeat } =
    await import('./lib/pg-boss-scheduler/system-tasks');
  await heartbeatSystemSchedulerNode();
  startSchedulerHeartbeat();
  if (apiRuntime) apiRole = await apiRuntime.startApiRole();
});
markApplicationStartupReady();
logger.info('Application startup complete', {
  roles: config.roles.list,
  durationMs: Math.round(performance.now() - startupStarted),
});

if (!shuttingDown) void withSystemDbScope('startup:warmup-openapi', () => Promise.resolve(apiRole?.warmupOpenApiDoc()));
if (workerRuntime)
  void withSystemDbScope('startup:worker-activate', () => workerRuntime.activateWorkerJobs()).catch((err) =>
    logger.error('Worker maintenance failed', err),
  );
void import('./services/cms/cms-search.service')
  .then((module) => withSystemDbScope('startup:cms-search-dict', () => module.reloadCmsSearchDict()))
  .catch((err) => logger.warn('Failed to load CMS search dictionary', err));

// 崩溃哨兵补投：上一次进程异常退出（uncaughtException / unhandledRejection）的告警
// 由本次健康进程读取哨兵后经通知中心补发；失败保留哨兵下次重试，绝不阻断启动
void import('./services/platform/crash-report.service')
  .then((m) => withSystemDbScope('startup:crash-sentinels', () => m.replayCrashSentinelsOnStartup()))
  .catch((err) => logger.error('[crash-report] 崩溃哨兵补投模块加载失败', err));
