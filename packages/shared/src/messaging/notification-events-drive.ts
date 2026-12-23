import { defineNotificationEvents, eventVars } from './notification-event-types';

export const driveNotificationEvents = defineNotificationEvents({
  // ─── 企业网盘 ─────────────────────────────────────────────────────────────
  'drive.space.orphaned': {
    group: 'drive',
    label: '网盘空间待接管',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ spaceId: number; spaceName: string }>(),
    title: '空间「{{spaceName}}」需要接管',
    content: '空间归属的用户或部门已删除，请前往空间治理完成交接。',
  },
  'drive.node.changed': {
    group: 'drive',
    label: '关注的文件发生变更',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ nodeId: number; nodeName: string; changes: number }>(),
    title: '「{{nodeName}}」有新动态',
    content: '你关注的文件或文件夹发生了 {{changes}} 次变更，点击查看。',
  },
  'drive.comment.created': {
    group: 'drive',
    label: '文件收到评论或提及',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    rateLimit: { limit: 20, windowMinutes: 60 },
    vars: eventVars<{ nodeId: number; nodeName: string; authorName: string; comment: string }>(),
    title: '{{authorName}} 评论了「{{nodeName}}」',
    content: '{{comment}}',
  },
  'drive.node.shared': {
    group: 'drive',
    label: '文件 / 文件夹被授权给我',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    rateLimit: { limit: 20, windowMinutes: 60 },
    vars: eventVars<{ nodeId: number; nodeName: string; nodeType: string; roleLabel: string; grantorName: string }>(),
    title: '{{grantorName}} 向你共享了{{nodeType}}「{{nodeName}}」',
    content: '{{grantorName}} 将{{nodeType}}「{{nodeName}}」授权给你（{{roleLabel}}），点击前往查看。',
  },
  'drive.space.member_added': {
    group: 'drive',
    label: '被加入协作空间',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ spaceId: number; spaceName: string; roleLabel: string; operatorName: string }>(),
    title: '你已加入协作空间「{{spaceName}}」',
    content: '{{operatorName}} 将你加入协作空间「{{spaceName}}」（{{roleLabel}}）。',
  },
  'drive.space.quota_warning': {
    group: 'drive',
    label: '空间配额预警',
    severity: 'important',
    inAppType: 'warning',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ spaceId: number; spaceName: string; usedText: string; quotaText: string; percent: number }>(),
    title: '空间「{{spaceName}}」已用 {{percent}}%',
    content: '空间「{{spaceName}}」已使用 {{usedText}} / {{quotaText}}，请及时清理回收站或联系管理员扩容。',
  },
  'drive.batch_download.ready': {
    group: 'drive',
    label: '打包下载已就绪',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ fileCount: number; sizeText: string }>(),
    title: '打包下载已就绪',
    content: '你请求打包的 {{fileCount}} 个文件（{{sizeText}}）已准备完成，点击下载。',
  },
  'drive.access.requested': {
    group: 'drive',
    label: '收到文件访问申请',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    rateLimit: { limit: 30, windowMinutes: 60 },
    vars: eventVars<{
      requestId: number;
      nodeId: number;
      nodeName: string;
      requesterName: string;
      roleLabel: string;
      reason: string;
    }>(),
    title: '{{requesterName}} 申请访问「{{nodeName}}」',
    content: '{{requesterName}} 申请获得「{{nodeName}}」的{{roleLabel}}权限{{reason}}，请前往处理。',
  },
  'drive.access.decided': {
    group: 'drive',
    label: '访问申请已处理',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{
      requestId: number;
      nodeId: number;
      nodeName: string;
      resultText: string;
      deciderName: string;
      note: string;
    }>(),
    title: '你对「{{nodeName}}」的访问申请{{resultText}}',
    content: '{{deciderName}} 已{{resultText}}你的访问申请{{note}}。',
  },
  'drive.share.expiring': {
    group: 'drive',
    label: '外链即将到期',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ shareId: number; nodeId: number; nodeName: string; expireAt: string }>(),
    title: '外链「{{nodeName}}」即将到期',
    content: '你创建的外链将于 {{expireAt}} 到期，如需继续分享请及时延长有效期。',
  },
  'drive.grant.expiring': {
    group: 'drive',
    label: '临时授权即将到期',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ nodeId: number; nodeName: string; roleLabel: string; expireAt: string }>(),
    title: '「{{nodeName}}」的临时授权即将到期',
    content: '你对「{{nodeName}}」的{{roleLabel}}权限将于 {{expireAt}} 到期，如需继续访问请联系管理者或提交访问申请。',
  },
  'drive.collect.received': {
    group: 'drive',
    label: '文件收集收到新文件',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    rateLimit: { limit: 20, windowMinutes: 60 },
    vars: eventVars<{ shareId: number; nodeId: number; nodeName: string; fileName: string; submitterName: string }>(),
    title: '「{{nodeName}}」收到新文件',
    content: '{{submitterName}} 通过收集链接提交了「{{fileName}}」。',
  },
  'drive.quota.requested': {
    group: 'drive',
    label: '收到空间扩容申请',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{
      requestId: number;
      spaceId: number;
      spaceName: string;
      requesterName: string;
      requestedGb: number;
      reason: string;
    }>(),
    title: '{{requesterName}} 申请为「{{spaceName}}」扩容至 {{requestedGb}} GB',
    content: '请前往空间治理审批扩容申请{{reason}}。',
  },
  'drive.quota.decided': {
    group: 'drive',
    label: '扩容申请已处理',
    severity: 'normal',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{
      requestId: number;
      spaceId: number;
      spaceName: string;
      resultText: string;
      deciderName: string;
      note: string;
    }>(),
    title: '「{{spaceName}}」的扩容申请{{resultText}}',
    content: '{{deciderName}} 已{{resultText}}你的扩容申请{{note}}。',
  },
  'drive.security.alert': {
    group: 'drive',
    label: '网盘异常行为告警',
    severity: 'critical',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ kind: string; subject: string; count: number; windowMinutes: number; detail: string }>(),
    title: '网盘异常：{{kind}}',
    content: '{{subject}} 在 {{windowMinutes}} 分钟内触发 {{count}} 次{{detail}}，请前往动态审计核查。',
  },
  'drive.legal_hold.changed': {
    group: 'drive',
    label: '文件法律保留变更',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ nodeId: number; nodeName: string; actionText: string; operatorName: string; reason: string }>(),
    title: '「{{nodeName}}」{{actionText}}',
    content: '{{operatorName}} 对「{{nodeName}}」{{actionText}}{{reason}}。',
  },
  'identity.access.requested': {
    group: 'identity',
    label: '权限申请已提交',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ requestId: number; applicantName: string; targetName: string; riskLevel: string }>(),
    title: '收到权限申请',
    content: '{{applicantName}} 为 {{targetName}} 提交了 {{riskLevel}} 权限申请。',
  },
  'identity.access.approved': {
    group: 'identity',
    label: '权限申请已通过',
    severity: 'important',
    inAppType: 'approved',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{
      requestId: number;
      targetName: string;
      startsAt: string;
      expiresAt: string;
      validityText: string;
    }>(),
    title: '权限申请已通过',
    content: '{{targetName}} 的审批权限已发放：{{validityText}}。',
  },
  'identity.access.rejected': {
    group: 'identity',
    label: '权限申请被驳回',
    severity: 'important',
    inAppType: 'rejected',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ requestId: number; targetName: string; reason: string }>(),
    title: '权限申请被驳回',
    content: '{{targetName}} 的权限申请被驳回：{{reason}}',
  },
  'identity.access.expiring': {
    group: 'identity',
    label: '临时权限即将到期',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ grantId: number; targetName: string; expiresAt: string }>(),
    title: '临时权限即将到期',
    content: '{{targetName}} 的临时权限将于 {{expiresAt}} 到期。',
  },
  'identity.access.expired': {
    group: 'identity',
    label: '临时权限已到期',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ grantId: number; targetName: string }>(),
    title: '临时权限已到期',
    content: '{{targetName}} 的临时权限已自动失效。',
  },
  'identity.access.revoked': {
    group: 'identity',
    label: '临时权限已撤销',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ grantId: number; targetName: string; reason: string }>(),
    title: '临时权限已撤销',
    content: '{{targetName}} 的临时权限已被撤销：{{reason}}',
  },
  'identity.access.review_decided': {
    group: 'identity',
    label: '权限复核处置结果',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{
      campaignId: number;
      itemId: number;
      targetName: string;
      sourceLabel: string;
      decisionLabel: string;
      summary: string;
    }>(),
    title: '权限复核已处置',
    content: '{{targetName}} 的「{{sourceLabel}}」复核结果为{{decisionLabel}}：{{summary}}',
  },
  'identity.access.review_due': {
    group: 'identity',
    label: '权限复核待处理',
    severity: 'important',
    defaultChannels: ['inapp'],
    availableChannels: ['inapp', 'email'],
    vars: eventVars<{ campaignId: number; campaignName: string; pendingCount: number; dueAt: string }>(),
    title: '权限复核待处理',
    content: '复核批次「{{campaignName}}」还有 {{pendingCount}} 项待处理，截止 {{dueAt}}。',
  },
});
