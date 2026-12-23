import { defineNotificationEvents, eventVars } from './notification-event-types';

export const opsNotificationEvents = defineNotificationEvents({
  // ─── 组织与租户 ─────────────────────────────────────────────────────────────
  'identity.tenant.expiring': {
    group: 'identity',
    label: '租户即将到期',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    bypassQuietHours: true,
    vars: eventVars<{ tenantName: string; days: number; expireAt: string }>(),
    title: '租户「{{tenantName}}」将于 {{days}} 天后到期',
    content:
      '租户「{{tenantName}}」将于 {{expireAt}} 到期（剩余 {{days}} 天），到期后系统将自动停用该租户，请及时续期。',
  },
  'identity.tenant.expired': {
    group: 'identity',
    label: '租户已到期停用',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    // 直接导致租户下所有人无法登录，关掉它等于让人在毫无预警的情况下失去访问
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ tenantName: string; expireAt: string }>(),
    title: '租户「{{tenantName}}」已到期停用',
    content:
      '租户「{{tenantName}}」已于 {{expireAt}} 到期，系统已自动停用，该租户用户将无法登录。如需继续使用请联系平台管理员续期。',
  },
  'identity.impersonation.started': {
    group: 'identity',
    label: '账号被管理员模拟登录',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    // 账号安全透明度：被模拟的人必须知道有人以自己的身份在操作，不允许关闭
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ impersonatorName: string; reason: string; mode: string; expiresAt: string }>(),
    title: '管理员 {{impersonatorName}} 正以你的身份登录系统',
    content:
      '管理员 {{impersonatorName}} 已开始以你的账号身份进入系统（{{mode}}），原因：{{reason}}。该会话将于 {{expiresAt}} 自动结束，全部操作均记录为该管理员所为。',
  },
  'identity.login.burst_alert': {
    group: 'identity',
    label: '登录失败突增（疑似爆破）',
    description: '同一账号在窗口内出现多个失败来源或失败量异常时提醒安全管理员',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    // 攻击进行中的告警，等免打扰时段结束再送达就失去了处置窗口；
    // 幂等由登录守卫按「账号 + 原因 + 窗口」去重，无需再配 rateLimit
    bypassQuietHours: true,
    vars: eventVars<{
      username: string;
      kindLabel: string;
      failureCount: number;
      sourceCount: number;
      windowMinutes: number;
      ip: string;
    }>(),
    title: '[安全告警] 账号「{{username}}」登录失败突增',
    content:
      '{{kindLabel}}：窗口 {{windowMinutes}} 分钟内该账号失败 {{failureCount}} 次、涉及 {{sourceCount}} 个来源 IP（最近来源 {{ip}}）。账号不会被锁定，请前往登录日志核查是否为真实攻击。',
  },
  'ops.log_files.zip_ready': {
    group: 'ops',
    label: '日志打包下载已就绪',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ fileCount: number; sizeText: string }>(),
    title: '日志打包下载已就绪',
    content: '你请求打包的 {{fileCount}} 个日志文件（{{sizeText}}）已准备完成，点击下载。',
  },
  // ─── 运维与告警 ─────────────────────────────────────────────────────────────
  // 告警类事件由管理员在规则上显式指定渠道与接收人，收件人不得自行关闭：
  // 「配了规则却没人收到」正是这套系统最不能出现的失效模式。
  'ops.monitor.alert': {
    group: 'ops',
    label: '系统监控告警',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'push'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ ruleName: string; tag: string; message: string }>(),
    title: '[监控{{tag}}] {{ruleName}}',
    content: '{{message}}',
  },
  'ops.monitor.alert_test': {
    group: 'ops',
    label: '监控告警渠道测试',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    // 试发的目的就是验证渠道配置本身，被收件人偏好挡掉会让「测试通过但没收到」变成误判
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ ruleName: string; message: string }>(),
    title: '[监控告警测试] {{ruleName}}',
    content: '{{message}}',
  },
  'ops.error.alert': {
    group: 'ops',
    label: '错误监控告警（前端错误 / 服务端异常）',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'push'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ ruleName: string; detail: string }>(),
    title: '[错误告警] {{ruleName}}',
    content: '{{detail}}',
  },
  'ops.server.crashed': {
    group: 'ops',
    label: '服务进程崩溃重启',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    mandatory: true,
    bypassQuietHours: true,
    // 由重启后的进程读崩溃哨兵补投（crash-report.service），按哨兵文件 dedupeKey 幂等；
    // 告警必达，不配 rateLimit——单次启动的补投量已由服务侧上限约束
    vars: eventVars<{ kind: string; message: string; crashedAt: string; pid: number; uptimeSec: number }>(),
    title: '[系统] 服务进程崩溃后已自动重启',
    content:
      '服务进程于 {{crashedAt}} 异常退出（{{kind}}：{{message}}，pid {{pid}}，已运行 {{uptimeSec}} 秒），现已自动重启。请前往「日志查看器」排查崩溃原因。',
  },
  'ops.ssl.cert_expiring': {
    group: 'ops',
    label: 'SSL 证书到期提醒',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ detail: string }>(),
    title: 'SSL 证书到期提醒',
    content: '{{detail}}，请及时更换证书。',
  },
  'ops.deploy.finished': {
    group: 'ops',
    label: '应用部署结束（成功 / 部分失败 / 失败）',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'chat'],
    // 一次 run 一条，发给发起人；失败即时可见，成功也留痕（部署是需要回看的运维动作）
    vars: eventVars<{
      appName: string;
      targetName: string;
      kindLabel: string;
      version: string;
      statusLabel: string;
      summary: string;
      subject: string;
    }>(),
    title: '[部署] {{appName}} · {{targetName}} {{kindLabel}}{{statusLabel}}',
    content: '{{subject}} → {{targetName}}：{{summary}}',
  },
  'ops.scheduler.job_failed': {
    group: 'ops',
    label: '定时任务执行失败',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'chat'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ jobName: string; errorMessage: string }>(),
    title: '定时任务执行失败',
    content: '任务「{{jobName}}」执行失败：{{errorMessage}}',
  },
  'ops.rate_limit.spike': {
    group: 'ops',
    label: '接口限流拦截突增',
    description: '某条限流规则的小时拦截数达到其配置的告警阈值',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    // 派发侧按 规则+小时 携带 dedupeKey，同一小时只告警一次，无需再配 rateLimit
    vars: eventVars<{ ruleName: string; blockedCount: number; threshold: number; hour: string }>(),
    title: '[限流告警] {{ruleName}} 拦截突增',
    content:
      '限流规则「{{ruleName}}」在 {{hour}} 时段已拦截 {{blockedCount}} 次，达到告警阈值 {{threshold}}。请在「系统设置 → 接口限流」检查是否为攻击流量或阈值配置过严。',
  },
  'ops.scheduler.task_alert': {
    group: 'ops',
    label: '系统调度任务告警',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'chat'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ taskTitle: string; taskName: string; module: string; runId: number; alertMessage: string }>(),
    title: '[系统调度告警] {{taskTitle}}',
    content: '任务「{{taskTitle}}」（{{module}} / {{taskName}}，运行 #{{runId}}）触发告警：{{alertMessage}}',
  },
  'ops.license.expiring': {
    group: 'ops',
    label: 'License 即将到期 / 宽限期提醒',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    // 巡检任务按天触发并带 dedupeKey，无需再配 rateLimit
    vars: eventVars<{ statusText: string; expiresAt: string; graceUntil: string }>(),
    title: '[License] {{statusText}}',
    content:
      '部署授权{{statusText}}（到期 {{expiresAt}}，宽限截止 {{graceUntil}}），请及时联系供应商续期并在「系统设置 → License 授权」中激活新文件。',
  },
  'ops.license.invalid': {
    group: 'ops',
    label: 'License 失效告警',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ reason: string }>(),
    title: '[License] 部署授权失效',
    content: '部署授权已失效：{{reason}}。required 模式下增值功能将进入受限状态，请尽快处理。',
  },
  // ─── IoT 设备 ───────────────────────────────────────────────────────────────
  // 告警接收人由规则显式指定（notifyUserIds），必达语义同系统监控告警。
  'iot.alarm.triggered': {
    group: 'iot',
    label: 'IoT 设备告警触发',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'push'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ ruleName: string; deviceName: string; sn: string; levelText: string; message: string }>(),
    title: '[IoT{{levelText}}] {{ruleName}}',
    content: '设备「{{deviceName}}」（SN: {{sn}}）触发告警：{{message}}',
  },
  'iot.alarm.resolved': {
    group: 'iot',
    label: 'IoT 设备告警恢复',
    severity: 'important',
    inAppType: 'resolved',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    vars: eventVars<{ ruleName: string; deviceName: string; sn: string; message: string }>(),
    title: '[IoT 恢复] {{ruleName}}',
    content: '设备「{{deviceName}}」（SN: {{sn}}）告警已恢复：{{message}}',
  },
  'iot.alarm.escalated': {
    group: 'iot',
    label: 'IoT 告警升级',
    description: '告警触发后超过规则配置时长仍未认领/未恢复，升级通知值班主管',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook', 'push'],
    mandatory: true,
    bypassQuietHours: true,
    vars: eventVars<{ ruleName: string; deviceName: string; sn: string; minutes: string; message: string }>(),
    title: '[IoT 升级] {{ruleName}} 超 {{minutes}} 分钟未处理',
    content: '设备「{{deviceName}}」（SN: {{sn}}）告警超过 {{minutes}} 分钟未认领：{{message}}',
  },
  'iot.automation.triggered': {
    group: 'iot',
    label: 'IoT 场景联动通知',
    description: '联动规则的「发送通知」动作，接收人由规则显式指定',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email', 'webhook'],
    rateLimit: { limit: 30, windowMinutes: 60 },
    vars: eventVars<{ automationName: string; deviceName: string; sn: string; detail: string }>(),
    title: '[IoT 联动] {{automationName}}',
    content: '设备「{{deviceName}}」（SN: {{sn}}）触发场景联动：{{detail}}',
  },
});
