import logger from '../lib/logger';
import { MONITOR_SYSTEM_TASKS } from '@zenith/shared/platform';
import { registerSystemRecurringJob } from '../lib/pg-boss-scheduler';

/**
 * 启动时注册的系统级周期任务入口。
 *
 * 新增系统后台任务时优先放在这里，页面会自动从 pg-boss-scheduler 的注册表读取。
 * 数据保留类清理统一由 `data-retention` 任务驱动，策略声明见 `lib/retention/policies.ts`，
 * 不要为单张日志表新增独立清理任务。
 */
export async function registerSystemTasks(): Promise<void> {
  const { runMaintenanceLifecycle } = await import('../services/ops/maintenance.service');
  await registerSystemRecurringJob({ name: 'maintenance-lifecycle', title: '维护计划与自动恢复', module: '维护模式', cronExpression: '* * * * *', allowManualRun: true, manualSingleton: true,
    description: '每分钟执行维护提醒、到点开始和显式设置的自动恢复；读取当前时段，过期窗口取消，重复执行幂等。', run: runMaintenanceLifecycle });
  const { dispatchExportPresets } = await import('../services/tasks/export-presets.service');
  await registerSystemRecurringJob({ name: 'export-preset-dispatch', title: '定时导出调度', module: '导出中心', cronExpression: '* * * * *', allowManualRun: true, description: '按创建人当前权限生成脱敏导出，结果通过任务通知触达；不发送文件附件。', run: dispatchExportPresets });
  const { dispatchCmsDeploymentRetention } = await import('../services/cms/cms-deployment-retention-tasks');
  await registerSystemRecurringJob({ name: 'cms-deployment-retention', title: 'CMS 部署存储保留治理', module: 'CMS内容管理', cronExpression: '15 * * * *', allowManualRun: true,
    description: '每小时对启用自动回收的站点（默认启用，可在发布中心「部署容量」按站点关闭）提交存储治理任务，执行时重新保护在线、重要、构建基础及交付引用的代次。', run: dispatchCmsDeploymentRetention });
  const { dispatchCmsContentReviewScans } = await import('../services/cms/cms-content-review-tasks');
  await registerSystemRecurringJob({
    name: 'cms-content-review-scan', title: 'CMS 内容定期复核巡检', module: 'CMS内容管理', cronExpression: '10 * * * *', allowManualRun: true,
    description: '按策略检查当前在线修订、资料有效期、素材授权和失效链接，将风险分派至编辑事项，不自动发布。', run: dispatchCmsContentReviewScans,
  });
  const { observeCmsEditorialTaskOutcomes } = await import('../services/cms/cms-editorial-outcomes.service');
  await registerSystemRecurringJob({
    name:'cms-editorial-outcome-observation',title:'CMS 编辑事项效果复盘',module:'CMS内容管理',cronExpression:'*/15 * * * *',allowManualRun:true,
    description:'按实际解决修订的激活时点建立7天/30天观察，覆盖不足或样本不足不认定改善。',run:observeCmsEditorialTaskOutcomes,
  });
  const { drainCmsTelemetryOutbox, drainCmsTelemetryAttributions } = await import('../services/cms/cms-telemetry-business');
  await registerSystemRecurringJob({
    name: 'cms-telemetry-delivery', title: 'CMS 成功转化可靠投递', module: 'CMS内容管理',
    cronExpression: '* * * * *', allowManualRun: true,
    description: '按站点公平领取、短事务与指数退避连续排空成功转化；与内容定时发布独立运行。',
    run: async () => {
      const result = await drainCmsTelemetryOutbox();
      return `已投递 ${result.delivered}，幂等去重 ${result.duplicates}，失败 ${result.failed}`;
    },
  });
  await registerSystemRecurringJob({
    name: 'cms-telemetry-attribution', title: 'CMS 延迟转化归因', module: 'CMS内容管理',
    cronExpression: '* * * * *', allowManualRun: true,
    description: '在客户端迟到窗口内重算归因读模型，业务成功事实不变；窗口结束后结算。',
    run: async () => `重算 ${await drainCmsTelemetryAttributions()} 条成功转化归因`,
  });
  const { drainEntityWatchEvents } = await import('../services/platform/entity-watch-worker');
  await registerSystemRecurringJob({
    name: 'entity-watch-delivery', title: '对象关注通知补投', module: '跨对象关联',
    cronExpression: '* * * * *', allowManualRun: true,
    description: '处理与业务事件同事务保存的关注通知，重新校验对象和收件人权限，并通过通知中心可靠派发。',
    run: drainEntityWatchEvents,
  });
  const { planPaymentReconciliation } = await import('../services/payment/payment-recon-tasks');
  await registerSystemRecurringJob({
    name: 'payment-reconciliation-coverage', title: '支付账单覆盖与补跑', module: '支付中心',
    cronExpression: '*/15 * * * *', allowManualRun: true,
    description: '按渠道账户和出账时间补齐账期、重新获取未出账文件并通知逾期事项。',
    run: async () => {
      const result = await planPaymentReconciliation();
      return `新增账期 ${result.planned}，提交账单任务 ${result.submitted}`;
    },
  });
  const { registerRetentionPolicies, runAllPolicies } = await import('../lib/retention/index');
  await registerRetentionPolicies();
  await registerSystemRecurringJob({
    name: 'data-retention',
    title: '数据保留清理',
    module: '系统管理',
    cronExpression: '0 3 * * *',
    description: '每天按「数据保留策略」逐表分批清理超期数据；保留天数为 0 的策略跳过。',
    allowManualRun: true,
    run: async () => {
      const results = await runAllPolicies();
      if (results.length === 0) return '无超期数据';
      const total = results.reduce((sum, item) => sum + item.deleted, 0);
      const detail = results.map((item) => `${item.title} ${item.deleted}`).join('、');
      return `清理 ${total} 行：${detail}`;
    },
  });

  const { persistMetricSample } = await import('../services/platform/monitor-sampling.service');
  await registerSystemRecurringJob({
    ...MONITOR_SYSTEM_TASKS.sampling,
    run: async () => {
      const result = await persistMetricSample();
      if (!result.systemMetricStored && result.sqlQuerySamples === 0 && !result.wsTrendStored) return '本次无可用采样数据';
      return `已记录系统指标 ${result.systemMetricStored ? '1' : '0'} 条、SQL 查询 ${result.sqlQuerySamples} 条、WS 趋势 ${result.wsTrendStored ? '1' : '0'} 条`;
    },
  });

  const { evaluateMonitorAlerts } = await import('../services/platform/monitor-alert.service');
  await registerSystemRecurringJob({
    ...MONITOR_SYSTEM_TASKS.alerts,
    run: async () => {
      const { evaluated, fired, resolved } = await evaluateMonitorAlerts();
      return `规则 ${evaluated} 条，触发 ${fired} 条，恢复 ${resolved} 条`;
    },
  });

  const { cleanupExpiredExportFiles } = await import('../services/tasks/export-jobs.service');
  await registerSystemRecurringJob({
    name: 'export-file-cleanup',
    title: '导出文件自动清理',
    module: '导出中心',
    cronExpression: '0 3 * * *',
    description: '每天清理已过期的导出文件，并把任务状态标记为 expired。',
    allowManualRun: true,
    run: async () => {
      const cleaned = await cleanupExpiredExportFiles();
      return `清理了 ${cleaned} 个过期导出文件`;
    },
  });

  const { rollupShortLinkDailyStats } = await import('../services/short-link/short-link-rollup.service');
  await registerSystemRecurringJob({
    name: 'short-link-daily-rollup',
    title: '短链访问日聚合',
    module: '短链服务',
    cronExpression: '30 2 * * *',
    description: '把今天之前的短链点击明细按日物化到 short_link_daily_stats（幂等 upsert），先于数据保留清理执行，保证明细裁剪后长周期趋势仍可用。',
    allowManualRun: true,
    run: async () => {
      const rows = await rollupShortLinkDailyStats();
      return `聚合更新 ${rows} 行日统计`;
    },
  });

  const { scanExpiringShortLinks } = await import('../services/short-link/short-link-notify.service');
  await registerSystemRecurringJob({
    name: 'short-link-expiry-scan',
    title: '短链过期提醒扫描',
    module: '短链服务',
    cronExpression: '0 9 * * *',
    description: '每天扫描 72 小时内到期且仍启用的短链，经通知中心提醒创建人（幂等去重，调整有效期后会重新提醒）。',
    allowManualRun: true,
    run: async () => {
      const notified = await scanExpiringShortLinks();
      return notified > 0 ? `已提醒 ${notified} 条即将过期的短链` : '无即将过期的短链';
    },
  });

  const { runDueWorkflowSchedules } = await import('../services/workflow/workflow-schedules.service');
  await registerSystemRecurringJob({
    name: 'workflow-schedule-tick',
    title: '工作流定时发起扫描',
    module: '工作流',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的工作流定时发起规则，并推进下一次执行时间。',
    allowManualRun: true,
    run: async () => {
      await runDueWorkflowSchedules();
      return '工作流定时发起扫描完成';
    },
  });

  const { scanDueDirectorySyncSources } = await import('../services/identity/directory-sync-engine');
  await registerSystemRecurringJob({
    name: 'directory-sync-tick',
    title: '通讯录同步调度扫描',
    module: '通讯录同步',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期且启用的通讯录同步源，按各源的 cron 表达式顺序执行同步。',
    allowManualRun: true,
    manualSingleton: true,
    run: scanDueDirectorySyncSources,
  });

  const { runAccessGrantLifecycle } = await import('../services/identity/access-governance.service');
  const { reconcileAccessGovernance } = await import('../integrations/access-approval/reconcile');
  await registerSystemRecurringJob({
    name: 'identity-access-lifecycle',
    title: '权限临时授权生命周期扫描',
    module: '权限治理',
    cronExpression: '* * * * *',
    description: '每分钟激活到期临时授权、回收过期权限并发送到期提醒。',
    allowManualRun: true,
    manualSingleton: true,
    run: runAccessGrantLifecycle,
  });
  await registerSystemRecurringJob({
    name: 'identity-access-reconcile',
    title: '权限审批与授权对账',
    module: '权限治理',
    cronExpression: '*/5 * * * *',
    description: '对账权限申请的工作流状态与实际临时授权，修复进程中断造成的不一致。',
    allowManualRun: true,
    manualSingleton: true,
    run: reconcileAccessGovernance,
  });

  const { runAccessReviewLifecycle } = await import('../services/identity/access-review.service');
  await registerSystemRecurringJob({
    name: 'identity-access-review-due', title: '权限复核截止与复审扫描', module: '权限治理', cronExpression: '*/5 * * * *',
    description: '维护复核截止状态，并为到期例外和已完成复核的下次复审准备批次。', allowManualRun: true, manualSingleton: true,
    run: () => runAccessReviewLifecycle(),
  });
  await registerSystemRecurringJob({
    name: 'identity-access-review-scan', title: '周期权限复核范围扫描', module: '权限治理', cronExpression: '0 2 * * *',
    description: '按权限策略周期扫描角色、用户组、直接授权和临时授权；分批准备需要复核的来源快照。', allowManualRun: true, manualSingleton: true,
    run: () => runAccessReviewLifecycle({ scanNewSources: true }),
  });

  const { runWikiGovernanceTick } = await import('../services/wiki/governance.service');
  await registerSystemRecurringJob({
    name: 'wiki-governance-tick',
    title: '知识中心治理扫描',
    module: '知识中心',
    cronExpression: '30 8 * * *',
    description: '每天提醒过期/待复审文档的负责人，按保留天数清理回收站超期文档，并对账 AI 知识库同步副本。',
    allowManualRun: true,
    run: runWikiGovernanceTick,
  });

  const { registerWorkflowJobWorker, drainWorkflowJobs } = await import('../lib/workflow-jobs/index');
  await registerWorkflowJobWorker();
  await registerSystemRecurringJob({
    name: 'workflow-jobs-drain',
    title: '工作流作业兜底扫描',
    module: '工作流',
    cronExpression: '* * * * *',
    description: '每分钟巡检工作流账本，回收租约失效作业并合并通知 Worker；正常领取由短轮询持续处理。',
    allowManualRun: true,
    run: async () => {
      const r = await drainWorkflowJobs();
      return `工作流作业补投：回收 ${r.recovered}，已投递 ${r.requeued}，死信 ${r.dead}`;
    },
  });

  const { reconcileReportFillWorkflows } = await import('../services/report/report-fill-reconciliation.service');
  await registerSystemRecurringJob({
    name: 'report-fill-workflow-reconcile',
    title: '填报审批与消费对账',
    module: '报表填报',
    cronExpression: '*/5 * * * *',
    description: '有界对账填报工作流终态、缺失实例链接及已批准记录的消费同步任务。',
    allowManualRun: true,
    run: async () => {
      const result = await reconcileReportFillWorkflows(100);
      return `填报对账完成：终态 ${result.bridged}，恢复实例 ${result.resumed}，提交同步 ${result.syncSubmitted}`;
    },
  });

  const { retryAppWebhookDeliveries } = await import('../services/open-platform/app-webhooks.service');
  await registerSystemRecurringJob({
    name: 'app-webhook-delivery-retry',
    title: '开放应用 Webhook 重试',
    module: '开放平台',
    cronExpression: '*/5 * * * *',
    description: '定期重试开放应用 Webhook 投递。',
    allowManualRun: true,
    run: retryAppWebhookDeliveries,
  });

  const { rollupOpenApiCallLogs } = await import('../services/open-platform/open-api-maintenance.service');
  await registerSystemRecurringJob({
    name: 'open-api-call-log-rollup',
    title: '开放 API 调用日志聚合',
    module: '开放平台',
    cronExpression: '20 1 * * *',
    description: '补齐全部未聚合完整日期的开放 API 统计，并回收过期客户端旧密钥与已发送配额告警。',
    allowManualRun: true,
    run: async () => {
      const result = await rollupOpenApiCallLogs();
      return `已补齐至 ${result.statDate}`;
    },
  });

  const { publishDueScheduledMessages } = await import('../services/messaging/channel.service');
  await registerSystemRecurringJob({
    name: 'channel-scheduled-publish',
    title: '频道定时消息发布',
    module: '消息渠道',
    cronExpression: '* * * * *',
    description: '每分钟发布到期的频道定时消息。',
    allowManualRun: true,
    run: async () => {
      await publishDueScheduledMessages();
      return '频道定时消息发布扫描完成';
    },
  });

  const { dispatchDueScheduledMessages } = await import('../services/chat/chat-scheduled.service');
  await registerSystemRecurringJob({
    name: 'chat-scheduled-dispatch',
    title: '聊天定时消息派发',
    module: '会话中心',
    cronExpression: '* * * * *',
    description: '每分钟派发到期的聊天定时消息（以发送者身份复用发送链路）。',
    allowManualRun: true,
    run: async () => {
      await dispatchDueScheduledMessages();
      return '聊天定时消息派发扫描完成';
    },
  });

  const { runMpKfSessionTimeouts } = await import('../services/mp/mp-kf-session.service');
  await registerSystemRecurringJob({
    name: 'mp-kf-session-tick',
    title: '公众号客服会话维护',
    module: '公众号',
    cronExpression: '* * * * *',
    description: '每分钟处理公众号客服会话超时、转接和自动关闭。',
    allowManualRun: true,
    run: runMpKfSessionTimeouts,
  });

  const { runDueMpBroadcasts } = await import('../services/mp/mp-broadcast.service');
  await registerSystemRecurringJob({
    name: 'mp-broadcast-tick',
    title: '公众号群发任务扫描',
    module: '公众号',
    cronExpression: '* * * * *',
    description: '每分钟扫描并发送到期的公众号群发任务。',
    allowManualRun: true,
    run: runDueMpBroadcasts,
  });

  const { runWorkflowEngineHealthCapture } = await import('../services/workflow/workflow-engine-ops.service');
  await registerSystemRecurringJob({
    name: 'workflow-engine-health-capture',
    title: '流程引擎健康采集',
    module: '工作流',
    cronExpression: '*/5 * * * *',
    description: '每 5 分钟采集平台级流程引擎健康快照，驱动健康趋势图与引擎健康告警指标。',
    allowManualRun: true,
    run: runWorkflowEngineHealthCapture,
  });

  const { registerAsyncTaskWorker, drainAsyncTasks } = await import('../lib/task-center/index');  await registerAsyncTaskWorker();
  await registerSystemRecurringJob({
    name: 'async-tasks-drain',
    title: '异步任务兜底扫描',
    module: '任务中心',
    cronExpression: '* * * * *',
    description: '每分钟回收心跳超时的卡死任务（崩溃/重启恢复，从断点续跑），并重投长时间未被领取的待执行任务。',
    allowManualRun: true,
    run: async () => {
      const r = await drainAsyncTasks();
      return `异步任务兜底：回收卡死 ${r.recovered}，重投 ${r.redispatched}${r.orphaned ? `，节点下线标记失败 ${r.orphaned}` : ''}`;
    },
  });

  const { gcDeadNodeQueues, purgeOrphanCronJobs, purgeOrphanSystemTasks } = await import('../lib/pg-boss-scheduler');
  await registerSystemRecurringJob({
    name: 'scheduler-node-queue-gc',
    title: '下线节点队列回收与孤儿对账',
    module: '任务中心',
    cronExpression: '*/10 * * * *',
    description: '每 10 分钟回收已下线进程遗留的节点亲和队列，并周期重试受对账围栏保护的孤儿清理（滚动发布窗口跳过删除，旧副本下线后由 leader 补清）；进程被强杀/崩溃时不会走优雅停机的队列删除。',
    allowManualRun: true,
    run: async () => {
      const purged = await gcDeadNodeQueues();
      // 破坏性对账只在启动时执行一次时，滚动窗口跳过后无人重试；挂到周期任务上由围栏（版本/摘要/leader）门控后补清
      await purgeOrphanCronJobs();
      await purgeOrphanSystemTasks();
      return purged > 0 ? `回收 ${purged} 条下线节点队列，孤儿对账已执行` : '无下线节点队列，孤儿对账已执行';
    },
  });

  const { cleanupExpiredWsDeliveries } = await import('../lib/ws-outbox');
  await registerSystemRecurringJob({
    name: 'ws-outbox-cleanup',
    title: 'WS 可靠投递过期清理',
    module: '任务中心',
    cronExpression: '*/10 * * * *',
    description: '每 10 分钟删除超过保留期（3 天）仍未被客户端 ack 的 WS 可靠投递行，避免发件箱无限膨胀。',
    allowManualRun: true,
    run: async () => {
      const cleaned = await cleanupExpiredWsDeliveries();
      return cleaned > 0 ? `清理 ${cleaned} 条过期未 ack 投递` : '无过期投递';
    },
  });

  const { runTenantExpiryCheck } = await import('../services/identity/tenant-lifecycle.service');
  await registerSystemRecurringJob({
    name: 'tenant-expiry-check',
    title: '租户到期巡检',
    module: '租户管理',
    cronExpression: '30 1 * * *',
    description: '每天自动停用已过期租户（并吊销其用户会话），到期前 7/3/1 天向租户管理员与平台超管发送站内信提醒。',
    allowManualRun: true,
    run: runTenantExpiryCheck,
  });

  const { runLicenseInspection } = await import('../services/platform/licensing.service');
  await registerSystemRecurringJob({
    name: 'license-inspection',
    title: 'License 授权巡检',
    module: '系统设置',
    cronExpression: '10 1 * * *',
    description: '每天重新验签当前 License 并同步状态（宽限/过期迁移、时钟回拨检测），到期前 30/7/3/1 天及状态变化时通知平台超管。LICENSE_MODE=off 时自动跳过。',
    allowManualRun: true,
    run: runLicenseInspection,
  });

  const { runUserGroupRuleSync } = await import('../services/identity/user-group-rules.service');
  await registerSystemRecurringJob({
    name: 'user-group-rule-sync',
    title: '动态用户组成员校准',
    module: '系统管理',
    cronExpression: '50 1 * * *',
    description: '每天全量重算动态用户组的成员物化结果，修复错过实时同步触发点（身份源批量变更、异常中断等）造成的漂移。',
    allowManualRun: true,
    run: runUserGroupRuleSync,
  });

  const { runMemberHousekeeping } = await import('../services/member/member-housekeeping.service');
  await registerSystemRecurringJob({
    name: 'member-housekeeping',
    title: '会员数据例行维护',
    module: '会员中心',
    cronExpression: '10 2 * * *',
    description: '每天结算到期积分与卡券，复查注销申请，发放生日礼，并按会员设置登记新人及权益到期提醒。',
    allowManualRun: true,
    run: runMemberHousekeeping,
  });

  const { dispatchDueReportDqRules } = await import('../services/report/report-dq.service');
  await registerSystemRecurringJob({
    name: 'report-dq-rule-scan',
    title: '报表数据质量规则扫描',
    module: '报表中心',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的数据质量规则并提交到任务中心。',
    allowManualRun: true,
    run: async () => {
      const result = await dispatchDueReportDqRules();
      return `数据质量扫描：检查 ${result.checked} 条，提交 ${result.submitted} 条`;
    },
  });

  const { dispatchDueReportSlaRules } = await import('../services/report/report-sla.service');
  await registerSystemRecurringJob({
    name: 'report-sla-rule-scan',
    title: '报表 SLA 规则扫描',
    module: '报表中心',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的 SLA 规则并提交到任务中心。',
    allowManualRun: true,
    run: async () => {
      const result = await dispatchDueReportSlaRules();
      return `SLA 扫描：检查 ${result.checked} 条，提交 ${result.submitted} 条`;
    },
  });

  const { cleanupStaleMaterializationSnapshots } = await import('../services/report/report-materialization.service');
  await registerSystemRecurringJob({
    name: 'report-materialization-snapshot-cleanup',
    title: '报表物化快照清理',
    module: '报表中心',
    cronExpression: '20 4 * * *',
    description: '每天清理已过期或超过保留期的持久化物化快照及托管文件。',
    allowManualRun: true,
    run: async () => {
      const count = await cleanupStaleMaterializationSnapshots();
      return `清理了 ${count} 个物化快照`;
    },
  });

  const { scanReportDeprecationSunsets } = await import('../services/report/report-asset.service');
  await registerSystemRecurringJob({
    name: 'report-asset-deprecation-scan',
    title: '报表资产弃用扫描',
    module: '报表中心',
    cronExpression: '5 * * * *',
    description: '每小时扫描已到生效时间的弃用公告；仅推进公告状态，不删除仍可能被血缘引用的资产。',
    allowManualRun: true,
    run: async () => {
      const count = await scanReportDeprecationSunsets();
      return `处理了 ${count} 条资产弃用公告`;
    },
  });

  const { publishScheduledCmsContents } = await import('../services/cms/cms-scheduled.service');
  await registerSystemRecurringJob({
    name: 'cms-scheduled-publish',
    title: 'CMS 定时发布',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的定时发布内容并自动发布（含增量静态化与搜索引擎推送）。',
    allowManualRun: true,
    run: publishScheduledCmsContents,
  });

  const { dispatchDueCmsDistributionRules } = await import('../services/cms/cms-distributions.service');
  await registerSystemRecurringJob({
    name: 'cms-distribution-schedule',
    title: 'CMS 定时内容分发',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的站群分发规则并提交可取消、可续跑的任务中心任务。',
    allowManualRun: true,
    run: dispatchDueCmsDistributionRules,
  });

  const { cleanupCmsRecycleBin } = await import('../services/cms/cms-contents.service');
  await registerSystemRecurringJob({
    name: 'cms-recycle-cleanup',
    title: 'CMS 回收站自动清理',
    module: 'CMS内容管理',
    cronExpression: '50 3 * * *',
    description: '每天按各站点「回收站保留天数」清理超期内容（彻底删除，含标签计数重算；0 天 = 永久保留）。',
    allowManualRun: true,
    run: async () => {
      const count = await cleanupCmsRecycleBin();
      return `清理了 ${count} 条回收站内容`;
    },
  });

  const { sweepIotOfflineAlarms } = await import('../services/iot/iot-alarms.service');
  const { sampleIotOnlineSnapshot } = await import('../services/iot/iot-rollup.service');
  await registerSystemRecurringJob({
    name: 'iot-offline-sweep',
    title: 'IoT 设备离线扫描',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟收敛设备持久化在线标记（Redis TTL 对账 + 离线事件打点），按启用的离线告警规则触发告警，并顺带落一条在线率快照（仪表盘趋势数据源）。',
    allowManualRun: true,
    run: async () => {
      const result = await sweepIotOfflineAlarms();
      await sampleIotOnlineSnapshot();
      return result;
    },
  });

  const { rollupIotTelemetryHourly } = await import('../services/iot/iot-rollup.service');
  await registerSystemRecurringJob({
    name: 'iot-telemetry-rollup',
    title: 'IoT 遥测小时聚合',
    module: 'IoT 设备',
    cronExpression: '*/10 * * * *',
    description: '每 10 分钟重算最近两个小时桶的数值属性聚合（min/max/avg/last，upsert 幂等），长窗口图表与仪表盘查聚合而非扫明细，图表滞后不超过 10 分钟。',
    allowManualRun: true,
    run: rollupIotTelemetryHourly,
  });

  const { ensureIotTelemetryPartitions } = await import('../services/iot/iot-partitions.service');
  await registerSystemRecurringJob({
    name: 'iot-telemetry-partition-maintain',
    title: 'IoT 遥测分区维护',
    module: 'IoT 设备',
    cronExpression: '20 * * * *',
    description: '每小时滚动预建遥测明细表未来 7 天的日分区（写入命中缺失分区时也会按需补建）；超期分区由「数据保留清理」任务整表 DROP。',
    allowManualRun: true,
    run: () => ensureIotTelemetryPartitions(),
  });
  // 启动即补齐：迁移只建了迁移当日前后的分区，长期未启动的环境靠这里接上
  void ensureIotTelemetryPartitions().catch((err) => {
    logger.warn(`[iot] 启动预建遥测分区失败: ${(err as Error).message}`);
  });

  const { sweepIotOtaTimeouts } = await import('../services/iot/iot-ota.service');
  await registerSystemRecurringJob({
    name: 'iot-ota-timeout-sweep',
    title: 'IoT OTA 超时收敛',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟把超过任务超时时长仍未终态的升级设备判为失败，全部终态后任务收敛为已完成。',
    allowManualRun: true,
    run: sweepIotOtaTimeouts,
  });

  const { sweepIotAlarmEscalations } = await import('../services/iot/iot-alarms.service');
  await registerSystemRecurringJob({
    name: 'iot-alarm-escalation-sweep',
    title: 'IoT 告警升级扫描',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟扫描超过规则升级时长仍未认领/未恢复的告警，升级通知升级接收人（每条告警至多一次；维护窗口内跳过）。',
    allowManualRun: true,
    run: sweepIotAlarmEscalations,
  });

  const { dispatchDueIotSchedules } = await import('../services/iot/iot-schedules.service');
  await registerSystemRecurringJob({
    name: 'iot-schedule-dispatch',
    title: 'IoT 计划任务调度',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟执行到期的设备计划任务（定时/周期性下发指令或期望属性），执行结果留痕。',
    allowManualRun: true,
    run: dispatchDueIotSchedules,
  });
}
