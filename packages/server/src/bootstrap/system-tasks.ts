import { MONITOR_SYSTEM_TASKS } from '@zenith/shared/platform';
import { registerSystemRecurringJobs, type SystemRecurringJobRegistration } from '../lib/pg-boss-scheduler';

/**
 * 启动时注册的系统级周期任务入口。
 *
 * 新增系统后台任务时优先放在这里，页面会自动从 pg-boss-scheduler 的注册表读取。
 * 数据保留类清理统一由 `data-retention` 任务驱动，策略声明见 `lib/retention/policies.ts`，
 * 不要为单张日志表新增独立清理任务。
 */
export function declareSystemTasks(): void {
  const registrations: SystemRecurringJobRegistration[] = [];
  registrations.push({
    name: 'maintenance-lifecycle',
    title: '维护计划与自动恢复',
    module: '维护模式',
    cronExpression: '* * * * *',
    allowManualRun: true,
    manualSingleton: true,
    description: '每分钟执行维护提醒、到点开始和显式设置的自动恢复；读取当前时段，过期窗口取消，重复执行幂等。',
    run: async () => (await import('../services/ops/maintenance.service')).runMaintenanceLifecycle(),
  });
  registrations.push({
    name: 'export-preset-dispatch',
    title: '定时导出调度',
    module: '导出中心',
    cronExpression: '* * * * *',
    allowManualRun: true,
    description: '按创建人当前权限生成脱敏导出，结果通过任务通知触达；不发送文件附件。',
    run: async () => (await import('../services/tasks/export-presets.service')).dispatchExportPresets(),
  });
  registrations.push({
    name: 'cms-deployment-retention',
    title: 'CMS 部署存储保留治理',
    module: 'CMS内容管理',
    cronExpression: '15 * * * *',
    allowManualRun: true,
    description:
      '每小时对启用自动回收的站点（默认启用，可在发布中心「部署容量」按站点关闭）提交存储治理任务，执行时重新保护在线、重要、构建基础及交付引用的代次。',
    run: async () => (await import('../services/cms/cms-deployment-retention-tasks')).dispatchCmsDeploymentRetention(),
  });
  registrations.push({
    name: 'cms-content-review-scan',
    title: 'CMS 内容定期复核巡检',
    module: 'CMS内容管理',
    cronExpression: '10 * * * *',
    allowManualRun: true,
    description: '按策略检查当前在线修订、资料有效期、素材授权和失效链接，将风险分派至编辑事项，不自动发布。',
    run: async () => (await import('../services/cms/cms-content-review-tasks')).dispatchCmsContentReviewScans(),
  });
  registrations.push({
    name: 'cms-editorial-outcome-observation',
    title: 'CMS 编辑事项效果复盘',
    module: 'CMS内容管理',
    cronExpression: '*/15 * * * *',
    allowManualRun: true,
    description: '按实际解决修订的激活时点建立7天/30天观察，覆盖不足或样本不足不认定改善。',
    run: async () => (await import('../services/cms/cms-editorial-outcomes.service')).observeCmsEditorialTaskOutcomes(),
  });
  registrations.push({
    name: 'cms-telemetry-delivery',
    title: 'CMS 成功转化可靠投递',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    allowManualRun: true,
    description: '按站点公平领取、短事务与指数退避连续排空成功转化；与内容定时发布独立运行。',
    run: async () => {
      const { drainCmsTelemetryOutbox } = await import('../services/cms/cms-telemetry-business');
      const result = await drainCmsTelemetryOutbox();
      return `已投递 ${result.delivered}，幂等去重 ${result.duplicates}，失败 ${result.failed}`;
    },
  });
  registrations.push({
    name: 'cms-telemetry-attribution',
    title: 'CMS 延迟转化归因',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    allowManualRun: true,
    description: '在客户端迟到窗口内重算归因读模型，业务成功事实不变；窗口结束后结算。',
    run: async () => {
      const { drainCmsTelemetryAttributions } = await import('../services/cms/cms-telemetry-business');
      return `重算 ${await drainCmsTelemetryAttributions()} 条成功转化归因`;
    },
  });
  registrations.push({
    name: 'entity-watch-delivery',
    title: '对象关注通知补投',
    module: '跨对象关联',
    cronExpression: '* * * * *',
    allowManualRun: true,
    description: '处理与业务事件同事务保存的关注通知，重新校验对象和收件人权限，并通过通知中心可靠派发。',
    run: async () => (await import('../services/platform/entity-watch-worker')).drainEntityWatchEvents(),
  });
  registrations.push({
    name: 'payment-reconciliation-coverage',
    title: '支付账单覆盖与补跑',
    module: '支付中心',
    cronExpression: '*/15 * * * *',
    allowManualRun: true,
    description: '按渠道账户和出账时间补齐账期、重新获取未出账文件并通知逾期事项。',
    run: async () => {
      const { planPaymentReconciliation } = await import('../services/payment/payment-recon-tasks');
      const result = await planPaymentReconciliation();
      return `新增账期 ${result.planned}，提交账单任务 ${result.submitted}`;
    },
  });
  registrations.push({
    name: 'data-retention',
    title: '数据保留清理',
    module: '系统管理',
    cronExpression: '0 3 * * *',
    missedPolicy: 'once',
    description: '每天按「数据保留策略」逐表分批清理超期数据；保留天数为 0 的策略跳过。',
    allowManualRun: true,
    run: async () => {
      const { runAllPolicies } = await import('../lib/retention/index');
      const results = await runAllPolicies();
      if (results.length === 0) return '无超期数据';
      const total = results.reduce((sum, item) => sum + item.deleted, 0);
      const detail = results.map((item) => `${item.title} ${item.deleted}`).join('、');
      return `清理 ${total} 行：${detail}`;
    },
  });

  registrations.push({
    ...MONITOR_SYSTEM_TASKS.sampling,
    run: async () => {
      const { persistMetricSample } = await import('../services/platform/monitor-sampling.service');
      const result = await persistMetricSample();
      if (!result.systemMetricStored && result.sqlQuerySamples === 0 && !result.wsTrendStored)
        return '本次无可用采样数据';
      return `已记录系统指标 ${result.systemMetricStored ? '1' : '0'} 条、SQL 查询 ${result.sqlQuerySamples} 条、WS 趋势 ${result.wsTrendStored ? '1' : '0'} 条`;
    },
  });

  registrations.push({
    ...MONITOR_SYSTEM_TASKS.alerts,
    run: async () => {
      const { evaluateMonitorAlerts } = await import('../services/platform/monitor-alert.service');
      const { evaluated, fired, resolved } = await evaluateMonitorAlerts();
      return `规则 ${evaluated} 条，触发 ${fired} 条，恢复 ${resolved} 条`;
    },
  });

  registrations.push({
    name: 'command-kernel-cleanup',
    title: '命令账本过期清理',
    module: '平台',
    cronExpression: '*/10 * * * *',
    description: '分批清理超过幂等保留期且已进入终态的命令、加密载荷与副作用记录；活跃命令不会清理。',
    allowManualRun: true,
    run: async () => {
      const { cleanupExpiredCommands } = await import('../lib/command-kernel');
      const deleted = await cleanupExpiredCommands();
      return deleted > 0 ? `清理 ${deleted} 条过期命令` : '无过期命令';
    },
  });
  registrations.push({
    name: 'export-file-cleanup',
    title: '导出文件自动清理',
    module: '导出中心',
    cronExpression: '0 3 * * *',
    description: '每天清理已过期的导出文件，并把任务状态标记为 expired。',
    allowManualRun: true,
    run: async () => {
      const { cleanupExpiredExportFiles } = await import('../services/tasks/export-jobs.service');
      const cleaned = await cleanupExpiredExportFiles();
      return `清理了 ${cleaned} 个过期导出文件`;
    },
  });

  registrations.push({
    name: 'short-link-daily-rollup',
    title: '短链访问日聚合',
    module: '短链服务',
    cronExpression: '30 2 * * *',
    description:
      '把今天之前的短链点击明细按日物化到 short_link_daily_stats（幂等 upsert），先于数据保留清理执行，保证明细裁剪后长周期趋势仍可用。',
    allowManualRun: true,
    run: async () => {
      const { rollupShortLinkDailyStats } = await import('../services/short-link/short-link-rollup.service');
      const rows = await rollupShortLinkDailyStats();
      return `聚合更新 ${rows} 行日统计`;
    },
  });

  registrations.push({
    name: 'short-link-expiry-scan',
    title: '短链过期提醒扫描',
    module: '短链服务',
    cronExpression: '0 9 * * *',
    description: '每天扫描 72 小时内到期且仍启用的短链，经通知中心提醒创建人（幂等去重，调整有效期后会重新提醒）。',
    allowManualRun: true,
    run: async () => {
      const { scanExpiringShortLinks } = await import('../services/short-link/short-link-notify.service');
      const notified = await scanExpiringShortLinks();
      return notified > 0 ? `已提醒 ${notified} 条即将过期的短链` : '无即将过期的短链';
    },
  });

  registrations.push({
    name: 'workflow-schedule-tick',
    title: '工作流定时发起扫描',
    module: '工作流',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的工作流定时发起规则，并推进下一次执行时间。',
    allowManualRun: true,
    run: async () => {
      const { runDueWorkflowSchedules } = await import('../services/workflow/workflow-schedules.service');
      await runDueWorkflowSchedules();
      return '工作流定时发起扫描完成';
    },
  });

  registrations.push({
    name: 'directory-sync-tick',
    title: '通讯录同步调度扫描',
    module: '通讯录同步',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期且启用的通讯录同步源，按各源的 cron 表达式顺序执行同步。',
    allowManualRun: true,
    manualSingleton: true,
    run: async () => (await import('../services/identity/directory-sync-engine')).scanDueDirectorySyncSources(),
  });

  registrations.push({
    name: 'identity-access-lifecycle',
    title: '权限临时授权生命周期扫描',
    module: '权限治理',
    cronExpression: '* * * * *',
    description: '每分钟激活到期临时授权、回收过期权限并发送到期提醒。',
    allowManualRun: true,
    manualSingleton: true,
    run: async () => (await import('../services/identity/access-governance.service')).runAccessGrantLifecycle(),
  });
  registrations.push({
    name: 'identity-access-reconcile',
    title: '权限审批与授权对账',
    module: '权限治理',
    cronExpression: '*/5 * * * *',
    description: '对账权限申请的工作流状态与实际临时授权，修复进程中断造成的不一致。',
    allowManualRun: true,
    manualSingleton: true,
    run: async () => (await import('../integrations/access-approval/reconcile')).reconcileAccessGovernance(),
  });

  registrations.push({
    name: 'identity-access-review-due',
    title: '权限复核截止与复审扫描',
    module: '权限治理',
    cronExpression: '*/5 * * * *',
    description: '维护复核截止状态，并为到期例外和已完成复核的下次复审准备批次。',
    allowManualRun: true,
    manualSingleton: true,
    run: async () => {
      const { runAccessReviewLifecycle } = await import('../services/identity/access-review.service');
      return runAccessReviewLifecycle();
    },
  });
  registrations.push({
    name: 'identity-access-review-scan',
    title: '周期权限复核范围扫描',
    module: '权限治理',
    cronExpression: '0 2 * * *',
    description: '按权限策略周期扫描角色、用户组、直接授权和临时授权；分批准备需要复核的来源快照。',
    allowManualRun: true,
    manualSingleton: true,
    run: async () => {
      const { runAccessReviewLifecycle } = await import('../services/identity/access-review.service');
      return runAccessReviewLifecycle({ scanNewSources: true });
    },
  });

  registrations.push({
    name: 'wiki-governance-tick',
    title: '知识中心治理扫描',
    module: '知识中心',
    cronExpression: '30 8 * * *',
    description: '每天提醒过期/待复审文档的负责人，按保留天数清理回收站超期文档，并对账 AI 知识库同步副本。',
    allowManualRun: true,
    run: async () => (await import('../services/wiki/governance.service')).runWikiGovernanceTick(),
  });

  registrations.push({
    name: 'workflow-jobs-drain',
    title: '工作流作业兜底扫描',
    module: '工作流',
    cronExpression: '* * * * *',
    description: '每分钟巡检工作流账本，回收租约失效作业并合并通知 Worker；正常领取由短轮询持续处理。',
    allowManualRun: true,
    run: async () => {
      const { drainWorkflowJobs } = await import('../lib/workflow-jobs/index');
      const r = await drainWorkflowJobs();
      return `工作流作业补投：回收 ${r.recovered}，已投递 ${r.requeued}，死信 ${r.dead}`;
    },
  });

  registrations.push({
    name: 'app-webhook-delivery-retry',
    title: '开放应用 Webhook 重试',
    module: '开放平台',
    cronExpression: '*/5 * * * *',
    description: '定期重试开放应用 Webhook 投递。',
    allowManualRun: true,
    run: async () => (await import('../services/open-platform/app-webhooks.service')).retryAppWebhookDeliveries(),
  });

  registrations.push({
    name: 'open-api-call-log-rollup',
    title: '开放 API 调用日志聚合',
    module: '开放平台',
    cronExpression: '20 1 * * *',
    description: '补齐全部未聚合完整日期的开放 API 统计，并回收过期客户端旧密钥与已发送配额告警。',
    allowManualRun: true,
    run: async () => {
      const { rollupOpenApiCallLogs } = await import('../services/open-platform/open-api-maintenance.service');
      const result = await rollupOpenApiCallLogs();
      return `已补齐至 ${result.statDate}`;
    },
  });

  registrations.push({
    name: 'channel-scheduled-publish',
    title: '频道定时消息发布',
    module: '消息渠道',
    cronExpression: '* * * * *',
    description: '每分钟发布到期的频道定时消息。',
    allowManualRun: true,
    run: async () => {
      const { publishDueScheduledMessages } = await import('../services/messaging/channel.service');
      await publishDueScheduledMessages();
      return '频道定时消息发布扫描完成';
    },
  });

  registrations.push({
    name: 'chat-scheduled-dispatch',
    title: '聊天定时消息派发',
    module: '会话中心',
    cronExpression: '* * * * *',
    description: '每分钟派发到期的聊天定时消息（以发送者身份复用发送链路）。',
    allowManualRun: true,
    run: async () => {
      const { dispatchDueScheduledMessages } = await import('../services/chat/chat-scheduled.service');
      await dispatchDueScheduledMessages();
      return '聊天定时消息派发扫描完成';
    },
  });

  registrations.push({
    name: 'mp-kf-session-tick',
    title: '公众号客服会话维护',
    module: '公众号',
    cronExpression: '* * * * *',
    description: '每分钟处理公众号客服会话超时、转接和自动关闭。',
    allowManualRun: true,
    run: async () => (await import('../services/mp/mp-kf-session.service')).runMpKfSessionTimeouts(),
  });

  registrations.push({
    name: 'mp-broadcast-tick',
    title: '公众号群发任务扫描',
    module: '公众号',
    cronExpression: '* * * * *',
    description: '每分钟扫描并发送到期的公众号群发任务。',
    allowManualRun: true,
    run: async () => (await import('../services/mp/mp-broadcast.service')).runDueMpBroadcasts(),
  });

  registrations.push({
    name: 'workflow-engine-health-capture',
    title: '流程引擎健康采集',
    module: '工作流',
    cronExpression: '*/5 * * * *',
    description: '每 5 分钟采集平台级流程引擎健康快照，驱动健康趋势图与引擎健康告警指标。',
    allowManualRun: true,
    run: async () =>
      (await import('../services/workflow/workflow-engine-ops.service')).runWorkflowEngineHealthCapture(),
  });

  registrations.push({
    name: 'async-tasks-drain',
    title: '异步任务兜底扫描',
    module: '任务中心',
    cronExpression: '* * * * *',
    description: '每分钟回收心跳超时的卡死任务（崩溃/重启恢复，从断点续跑），并重投长时间未被领取的待执行任务。',
    allowManualRun: true,
    run: async () => {
      const { drainAsyncTasks } = await import('../lib/task-center/index');
      const r = await drainAsyncTasks();
      return `异步任务兜底：回收卡死 ${r.recovered}，重投 ${r.redispatched}${r.orphaned ? `，节点下线标记失败 ${r.orphaned}` : ''}`;
    },
  });

  registrations.push({
    name: 'scheduler-node-queue-gc',
    title: '下线节点队列回收与孤儿对账',
    module: '任务中心',
    cronExpression: '*/10 * * * *',
    description:
      '每 10 分钟回收已下线进程遗留的节点亲和队列，并周期重试受对账围栏保护的孤儿清理（滚动发布窗口跳过删除，旧副本下线后由 leader 补清）；进程被强杀/崩溃时不会走优雅停机的队列删除。',
    allowManualRun: true,
    run: async () => {
      const { gcDeadNodeQueues, reconcileCronJobs, reconcileSystemSchedules, purgeOrphanSystemTasks } =
        await import('../lib/pg-boss-scheduler');
      const purged = await gcDeadNodeQueues();
      // 破坏性对账只在启动时执行一次时，滚动窗口跳过后无人重试；挂到周期任务上由围栏（版本/摘要/leader）门控后补清
      await reconcileCronJobs();
      await reconcileSystemSchedules();
      await purgeOrphanSystemTasks();
      return purged > 0 ? `回收 ${purged} 条下线节点队列，孤儿对账已执行` : '无下线节点队列，孤儿对账已执行';
    },
  });

  registrations.push({
    name: 'ws-outbox-cleanup',
    title: 'WS 可靠投递过期清理',
    module: '任务中心',
    cronExpression: '*/10 * * * *',
    description: '每 10 分钟删除超过保留期（3 天）仍未被客户端 ack 的 WS 可靠投递行，避免发件箱无限膨胀。',
    allowManualRun: true,
    run: async () => {
      const { cleanupExpiredWsDeliveries } = await import('../lib/ws-outbox');
      const cleaned = await cleanupExpiredWsDeliveries();
      return cleaned > 0 ? `清理 ${cleaned} 条过期未 ack 投递` : '无过期投递';
    },
  });

  registrations.push({
    name: 'tenant-expiry-check',
    title: '租户到期巡检',
    module: '租户管理',
    cronExpression: '30 1 * * *',
    missedPolicy: 'once',
    description: '每天自动停用已过期租户（并吊销其用户会话），到期前 7/3/1 天向租户管理员与平台超管发送站内信提醒。',
    allowManualRun: true,
    run: async () => (await import('../services/identity/tenant-lifecycle.service')).runTenantExpiryCheck(),
  });

  registrations.push({
    name: 'license-inspection',
    title: 'License 授权巡检',
    module: '系统设置',
    cronExpression: '10 1 * * *',
    missedPolicy: 'once',
    description:
      '每天重新验签当前 License 并同步状态（宽限/过期迁移、时钟回拨检测），到期前 30/7/3/1 天及状态变化时通知平台超管。LICENSE_MODE=off 时自动跳过。',
    allowManualRun: true,
    run: async () => (await import('../services/platform/licensing.service')).runLicenseInspection(),
  });

  registrations.push({
    name: 'user-group-rule-sync',
    title: '动态用户组成员校准',
    module: '系统管理',
    cronExpression: '50 1 * * *',
    description:
      '每天全量重算动态用户组的成员物化结果，修复错过实时同步触发点（身份源批量变更、异常中断等）造成的漂移。',
    allowManualRun: true,
    run: async () => (await import('../services/identity/user-group-rules.service')).runUserGroupRuleSync(),
  });

  registrations.push({
    name: 'member-housekeeping',
    title: '会员数据例行维护',
    module: '会员中心',
    cronExpression: '10 2 * * *',
    description: '每天结算到期积分与卡券，复查注销申请，发放生日礼，并按会员设置登记新人及权益到期提醒。',
    allowManualRun: true,
    run: async () => (await import('../services/member/member-housekeeping.service')).runMemberHousekeeping(),
  });

  registrations.push({
    name: 'report-dq-rule-scan',
    title: '报表数据质量规则扫描',
    module: '报表中心',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的数据质量规则并提交到任务中心。',
    allowManualRun: true,
    run: async () => {
      const { dispatchDueReportDqRules } = await import('../services/report/report-dq.service');
      const result = await dispatchDueReportDqRules();
      return `数据质量扫描：检查 ${result.checked} 条，提交 ${result.submitted} 条`;
    },
  });

  registrations.push({
    name: 'report-sla-rule-scan',
    title: '报表 SLA 规则扫描',
    module: '报表中心',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的 SLA 规则并提交到任务中心。',
    allowManualRun: true,
    run: async () => {
      const { dispatchDueReportSlaRules } = await import('../services/report/report-sla.service');
      const result = await dispatchDueReportSlaRules();
      return `SLA 扫描：检查 ${result.checked} 条，提交 ${result.submitted} 条`;
    },
  });

  registrations.push({
    name: 'report-materialization-snapshot-cleanup',
    title: '报表物化快照清理',
    module: '报表中心',
    cronExpression: '20 4 * * *',
    description: '每天清理已过期或超过保留期的持久化物化快照及托管文件。',
    allowManualRun: true,
    run: async () => {
      const { cleanupStaleMaterializationSnapshots } =
        await import('../services/report/report-materialization.service');
      const count = await cleanupStaleMaterializationSnapshots();
      return `清理了 ${count} 个物化快照`;
    },
  });

  registrations.push({
    name: 'report-asset-deprecation-scan',
    title: '报表资产弃用扫描',
    module: '报表中心',
    cronExpression: '5 * * * *',
    description: '每小时扫描已到生效时间的弃用公告；仅推进公告状态，不删除仍可能被血缘引用的资产。',
    allowManualRun: true,
    run: async () => {
      const { scanReportDeprecationSunsets } = await import('../services/report/report-asset.service');
      const count = await scanReportDeprecationSunsets();
      return `处理了 ${count} 条资产弃用公告`;
    },
  });

  registrations.push({
    name: 'cms-scheduled-publish',
    title: 'CMS 定时发布',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的定时发布内容并自动发布（含增量静态化与搜索引擎推送）。',
    allowManualRun: true,
    run: async () => (await import('../services/cms/cms-scheduled.service')).publishScheduledCmsContents(),
  });

  registrations.push({
    name: 'cms-distribution-schedule',
    title: 'CMS 定时内容分发',
    module: 'CMS内容管理',
    cronExpression: '* * * * *',
    description: '每分钟扫描到期的站群分发规则并提交可取消、可续跑的任务中心任务。',
    allowManualRun: true,
    run: async () => (await import('../services/cms/cms-distributions.service')).dispatchDueCmsDistributionRules(),
  });

  registrations.push({
    name: 'cms-recycle-cleanup',
    title: 'CMS 回收站自动清理',
    module: 'CMS内容管理',
    cronExpression: '50 3 * * *',
    description: '每天按各站点「回收站保留天数」清理超期内容（彻底删除，含标签计数重算；0 天 = 永久保留）。',
    allowManualRun: true,
    run: async () => {
      const { cleanupCmsRecycleBin } = await import('../services/cms/cms-contents.service');
      const count = await cleanupCmsRecycleBin();
      return `清理了 ${count} 条回收站内容`;
    },
  });

  registrations.push({
    name: 'iot-offline-sweep',
    title: 'IoT 设备离线扫描',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description:
      '每分钟收敛设备持久化在线标记（Redis TTL 对账 + 离线事件打点），按启用的离线告警规则触发告警，并顺带落一条在线率快照（仪表盘趋势数据源）。',
    allowManualRun: true,
    run: async () => {
      const { sweepIotOfflineAlarms } = await import('../services/iot/iot-alarms.service');
      const { sampleIotOnlineSnapshot } = await import('../services/iot/iot-rollup.service');
      const result = await sweepIotOfflineAlarms();
      await sampleIotOnlineSnapshot();
      return result;
    },
  });

  registrations.push({
    name: 'iot-telemetry-rollup',
    title: 'IoT 遥测小时聚合',
    module: 'IoT 设备',
    cronExpression: '*/10 * * * *',
    description:
      '每 10 分钟重算最近两个小时桶的数值属性聚合（min/max/avg/last，upsert 幂等），长窗口图表与仪表盘查聚合而非扫明细，图表滞后不超过 10 分钟。',
    allowManualRun: true,
    run: async () => (await import('../services/iot/iot-rollup.service')).rollupIotTelemetryHourly(),
  });

  registrations.push({
    name: 'iot-telemetry-partition-maintain',
    title: 'IoT 遥测分区维护',
    module: 'IoT 设备',
    cronExpression: '20 * * * *',
    description:
      '每小时滚动预建遥测明细表未来 7 天的日分区（写入命中缺失分区时也会按需补建）；超期分区由「数据保留清理」任务整表 DROP。',
    allowManualRun: true,
    run: async () => (await import('../services/iot/iot-partitions.service')).ensureIotTelemetryPartitions(),
  });
  registrations.push({
    name: 'iot-ota-timeout-sweep',
    title: 'IoT OTA 超时收敛',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟把超过任务超时时长仍未终态的升级设备判为失败，全部终态后任务收敛为已完成。',
    allowManualRun: true,
    run: async () => (await import('../services/iot/iot-ota.service')).sweepIotOtaTimeouts(),
  });

  registrations.push({
    name: 'iot-alarm-escalation-sweep',
    title: 'IoT 告警升级扫描',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description:
      '每分钟扫描超过规则升级时长仍未认领/未恢复的告警，升级通知升级接收人（每条告警至多一次；维护窗口内跳过）。',
    allowManualRun: true,
    run: async () => (await import('../services/iot/iot-alarms.service')).sweepIotAlarmEscalations(),
  });

  registrations.push({
    name: 'iot-schedule-dispatch',
    title: 'IoT 计划任务调度',
    module: 'IoT 设备',
    cronExpression: '* * * * *',
    description: '每分钟执行到期的设备计划任务（定时/周期性下发指令或期望属性），执行结果留痕。',
    allowManualRun: true,
    run: async () => (await import('../services/iot/iot-schedules.service')).dispatchDueIotSchedules(),
  });
  registrations.push(
    {
      name: 'files-gc',
      title: '托管文件孤儿对象回收',
      module: '文件与存储',
      cronExpression: '15 * * * *',
      allowManualRun: true,
      description: '回收超过宽限期且引用计数为零的托管文件对象和记录。',
      run: async () => (await import('../services/files/file-gc.service')).drainManagedFileGc(),
    },
    {
      name: 'drive-log-partitions',
      title: '网盘日志分区维护',
      module: '企业网盘',
      cronExpression: '5 * * * *',
      allowManualRun: true,
      run: async () => (await import('../services/drive/drive-partitions.service')).prepareDriveLogPartitions(),
    },
    {
      name: 'drive-renditions-reconcile',
      title: '网盘渲染任务补投',
      module: '企业网盘',
      cronExpression: '*/5 * * * *',
      allowManualRun: true,
      run: async () => (await import('../services/drive/drive-renditions.service')).reconcileDriveRenditions(),
    },
    {
      name: 'drive-subscription-changes',
      title: '网盘关注变更通知',
      module: '企业网盘',
      cronExpression: '* * * * *',
      allowManualRun: true,
      run: async () => {
        const { dispatchDriveSubscriptionChanges } = await import('../services/drive/drive-collaboration.service');
        const count = await dispatchDriveSubscriptionChanges();
        const { reportOrphanDriveSpaces } = await import('../services/drive/drive-handoff.service');
        await reportOrphanDriveSpaces();
        return '已派发 ' + count + ' 条变更摘要';
      },
    },
    {
      name: 'drive-expiry-reminders',
      title: '网盘外链 / 临时授权到期提醒',
      module: '企业网盘',
      cronExpression: '15 * * * *',
      allowManualRun: true,
      run: async () => {
        const { dispatchDriveExpiryReminders } = await import('../services/drive/drive-reminders.service');
        const result = await dispatchDriveExpiryReminders();
        return '已提醒外链 ' + result.shares + ' 条、临时授权 ' + result.grants + ' 条';
      },
    },
    {
      name: 'drive-security-alerts',
      title: '网盘异常行为告警',
      module: '企业网盘',
      cronExpression: '*/5 * * * *',
      allowManualRun: true,
      run: async () => {
        const { dispatchDriveSecurityAlerts } = await import('../services/drive/drive-security-alerts.service');
        return '本轮触发告警 ' + (await dispatchDriveSecurityAlerts()).alerts + ' 条';
      },
    },
  );
  registrations.push({
    name: 'oidc-backchannel-logout-delivery',
    title: 'OIDC Back-Channel Logout 投递',
    module: '身份安全',
    cronExpression: '* * * * *',
    allowManualRun: true,
    description: '扫描持久化 Back-Channel Logout 队列，按指数退避重试未送达的登出令牌并记录失败原因。',
    run: async () => {
      const { drainOidcBackchannelLogoutDeliveries } = await import('../services/open-platform/oidc-logout.service');
      const result = await drainOidcBackchannelLogoutDeliveries();
      return `已送达 ${result.delivered}，待重试 ${result.retrying}，失败 ${result.failed}`;
    },
  });
  registerSystemRecurringJobs(registrations);
}
