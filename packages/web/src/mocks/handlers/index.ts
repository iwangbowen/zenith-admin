import { accessGovernanceHandlers } from './access-governance';
import { cmsDeliveryHandlers } from './cms-delivery';
import { businessFileDetailHandlers } from './business-file-details';
import { entityWatchesHandlers } from './entity-watches';
import { workflowAttachmentHandlers } from './workflow-attachments';
import { authHandlers } from './auth';
import { commandHandlers } from './commands';
import { usersHandlers } from './users';
import { rolesHandlers } from './roles';
import { menusHandlers } from './menus';
import { departmentsHandlers } from './departments';
import { positionsHandlers } from './positions';
import { userGroupsHandlers } from './user-groups';
import { scopeMembersHandlers } from './scope-members';
import { dictsHandlers } from './dicts';
import { settingsHandlers } from './settings';
import { identitySecurityHandlers } from './identity-security';
import { impersonationHandlers } from './impersonation';
import { permissionMatrixHandlers } from './permission-matrix';
import { identityProvidersHandlers } from './identity-providers';
import { directorySyncHandlers } from './directory-sync';
import { announcementsHandlers } from './announcements';
import { filesHandlers } from './files';
import { exportJobsHandlers } from './export-jobs';
import { asyncTasksHandlers } from './async-tasks';
import { systemSchedulerHandlers } from './system-scheduler';
import { cronJobsHandlers } from './cron-jobs';
import { monitorHandlers } from './monitor';
import { observabilityHandlers } from './observability';
import { monitorAlertsHandlers } from './monitor-alerts';
import { sqlMonitorHandlers } from './sql-monitor';
import { sslCertificatesHandlers } from './ssl-certificates';
import { loginLogsHandlers } from './login-logs';
import { operationLogsHandlers } from './operation-logs';
import { apiAccessLogsHandlers } from './api-access-logs';
import { consoleLogsHandlers } from './console-logs';
import { sessionsHandlers } from './sessions';
import { regionsHandlers } from './regions';
import { emailConfigHandlers } from './email-config';
import { dashboardHandlers } from './dashboard';
import { oauthHandlers } from './oauth';
import { oauthConfigHandlers } from './oauth-config';
import { dbAdminHandlers } from './db-admin';
import { dbAdminBackupsHandlers } from './db-admin-backups';
import { opsOverviewHandlers } from './ops-overview';
import { jobMonitorHandlers } from './job-monitor';
import { opsHostHandlers } from './ops-hosts';
import { hostFileHandlers } from './host-files';
import { apiTokensHandlers } from './api-tokens';
import { tenantsHandlers } from './tenants';
import { tenantPackagesHandlers } from './tenant-packages';
import { licensingHandlers } from './licensing';
import { cacheHandlers } from './cache';
import { workflowHandlers } from './workflow';
import { workflowExtraHandlers } from './workflow-extra';
import { workflowFormsHandlers } from './workflow-forms';
import { workflowCategoriesHandlers } from './workflow-categories';
import { decisionTablesHandlers } from './decision-tables';
import { rulesP2Handlers } from './rules-p2';
import { userFeedbacksHandlers } from './user-feedbacks';
import { cmsHandlers, cmsP2Handlers, cmsP3Handlers, cmsP6Handlers } from './cms';
import { cmsStatsHandlers } from './cms-stats';
import { cmsStage3Handlers } from './cms-stage3';
import { cmsStage4Handlers } from './cms-stage4';
import { cmsStage5Handlers } from './cms-stage5';
import { cmsWidgetsHandlers } from './cms-widgets';
import { cmsEditorialHandlers } from './cms-editorial';
import { cmsComponentHandlers } from './cms-components';
import { cmsTaxonomyHandlers } from './cms-taxonomy';
import { cmsContentCollectionHandlers } from './cms-content-collections';
import { cmsMediaHandlers } from './cms-media';
import { cmsOperationsHandlers } from './cms-operations';
import { cmsContentReviewHandlers } from './cms-reviews';
import { cmsPageQualityHandlers } from './cms-page-quality';
import { cmsPagePresetHandlers } from './cms-page-presets';
import { cmsConfigurationStateHandlers } from './cms-configuration-state';
import { cmsDeploymentRetentionHandlers } from './cms-deployment-retention';
import { cmsBlueprintHandlers } from './cms-blueprints';
import { cmsReleaseHandlers } from './cms-releases';
import { wikiHandlers } from './wiki';
import { driveHandlers } from './drive';
import { appReleasesHandlers } from './app-releases';
import { deployHandlers } from './deploy';
import { pushHandlers } from './push';
import { broadcastHandlers } from './broadcasts';
import { shortLinksHandlers } from './short-links';
import { marketingHandlers } from './marketing';
import { memberPaymentOrderHandlers } from './member-payment-orders';
import { iotHandlers } from './iot';
import { traceHandlers } from './trace';
import { importJobsHandlers } from './import-jobs';
import { workflowAutomationsHandlers } from './workflow-automations';
import { workflowEventSubscriptionsHandlers } from './workflow-event-subscriptions';
import { workflowTriggerExecutionsHandlers } from './workflow-trigger-executions';
import { workflowHealthHandlers } from './workflow-health';
import { workflowDataSourcesHandlers } from './workflow-data-sources';
import { workflowConnectorsHandlers } from './workflow-connectors';
import { bizLeaveHandlers } from './biz-leave';
import { bizPayDemoHandlers } from './biz-pay-demo';
import { chatHandlers } from './chat';
import { chatBotsHandlers } from './chat-bots';
import { channelsHandlers } from './channels';
import { tagsHandlers } from './tags';
import { rateLimitHandlers } from './rate-limit';
import { retentionHandlers } from './retention';
import { emailTemplatesHandlers } from './email-templates';
import { emailSendLogsHandlers } from './email-send-logs';
import { smsConfigsHandlers } from './sms-configs';
import { mpAccountsHandlers } from './mp-accounts';
import { mpTagsHandlers } from './mp-tags';
import { mpFansHandlers } from './mp-fans';
import { mpMessagesHandlers } from './mp-messages';
import { mpAutoRepliesHandlers } from './mp-auto-replies';
import { mpMenuHandlers } from './mp-menu';
import { mpMaterialsHandlers } from './mp-materials';
import { mpDraftsHandlers } from './mp-drafts';
import { mpTemplatesHandlers } from './mp-templates';
import { mpStatsHandlers } from './mp-stats';
import { mpBroadcastsHandlers } from './mp-broadcasts';
import { mpQrcodesHandlers } from './mp-qrcodes';
import { mpKfAccountsHandlers } from './mp-kf-accounts';
import { mpKfSessionsHandlers } from './mp-kf-sessions';
import { mpConditionalMenusHandlers } from './mp-conditional-menus';
import { mpSecurityHandlers } from './mp-security';
import { mpJsSdkHandlers } from './mp-jssdk';
import { mpOAuthHandlers } from './mp-oauth';
import { smsTemplatesHandlers } from './sms-templates';
import { smsSendLogsHandlers } from './sms-send-logs';
import { aiProvidersHandlers } from './ai-providers';
import { aiConversationsHandlers } from './ai-conversations';
import { aiPromptTemplatesHandlers } from './ai-prompt-templates';
import { aiUsageHandlers } from './ai-usage';
import { aiExtrasHandlers } from './ai-extras';
import { aiP3Handlers } from './ai-p3';
import { userAiConfigHandlers } from './user-ai-config';
import { oauth2AppsHandlers } from './oauth2-apps';
import { apiScopesHandlers } from './api-scopes';
import { ratePlansHandlers } from './rate-plans';
import { openPlatformHandlers } from './open-platform';
import { appWebhooksHandlers } from './app-webhooks';
import { developerAppsHandlers } from './developer-apps';
import { oauth2AuthHandlers } from './oauth2-auth';
import { samlIdpHandlers } from './saml-idp';
import { inAppTemplatesHandlers } from './in-app-templates';
import { inAppMessagesHandlers } from './in-app-messages';
import { ipAccessLogsHandlers } from './ip-access-logs';
import { dataMaskHandlers } from './data-mask';
import { dbQueryFavoritesHandlers } from './db-query-favorites';
import { userPermissionsHandlers } from './user-permissions';
import { maintenanceHandlers } from './maintenance';
import { analyticsHandlers } from './analytics';
import { frontendErrorsHandlers } from './frontend-errors';
import { exceptionLogHandlers } from './exception-logs';
import { sessionReplaysHandlers } from './session-replays';
import { paymentHandlers } from './payment';
import { paymentExtHandlers } from './payment-ext';
import { paymentJournalHandlers } from './payment-journals';
import { paymentBExtHandlers } from './payment-bext';
import { paymentContractHandlers } from './payment-contracts';
import { paymentDisputeHandlers } from './payment-disputes';
import { paymentRiskOpsHandlers } from './payment-risk-ops';
import { paymentPreauthHandlers } from './payment-preauths';
import { memberFrontHandlers } from './member-front';
import { memberAdminHandlers } from './member-admin';
import { checkinHandlers } from './checkin';
import { terminalSessionsHandlers } from './terminal-sessions';
import { terminalFilesHandlers } from './terminal-files';
import { portsHandlers } from './ports';
import { nginxSitesHandlers } from './nginx-sites';
import { firewallHandlers } from './firewall';
import { reportHandlers } from './report';
import { reportPlatformHandlers } from './report-platform';
import { reportQualityCapacityHandlers } from './report-quality-capacity';
import { reportChatbiHandlers } from './report-chatbi';
import { reportFillHandlers } from './report-fill';
import { fallbackHandlers } from './fallback';
import { entityRelationsHandlers, entityTimelineHandlers } from './entity-relations';
import { notificationPoliciesHandlers, notificationPreferencesHandlers } from './notification-policies';
import { numberingHandlers } from './numbering';

export const handlers = [
  ...authHandlers,
  ...commandHandlers,
  ...usersHandlers,
  ...rolesHandlers,
  ...menusHandlers,
  ...departmentsHandlers,
  ...positionsHandlers,
  ...scopeMembersHandlers,
  ...userGroupsHandlers,
  ...dictsHandlers,
  ...settingsHandlers,
  ...identitySecurityHandlers,
  ...impersonationHandlers,
  ...permissionMatrixHandlers,
  ...identityProvidersHandlers,
  ...directorySyncHandlers,
  ...announcementsHandlers,
  ...businessFileDetailHandlers,
  ...filesHandlers,
  ...exportJobsHandlers,
  ...asyncTasksHandlers,
  ...systemSchedulerHandlers,
  ...cronJobsHandlers,
  ...monitorHandlers,
  ...observabilityHandlers,
  ...monitorAlertsHandlers,
  ...sqlMonitorHandlers,
  ...sslCertificatesHandlers,
  ...loginLogsHandlers,
  ...operationLogsHandlers,
  ...apiAccessLogsHandlers,
  ...consoleLogsHandlers,
  ...sessionsHandlers,
  ...regionsHandlers,
  ...emailConfigHandlers,
  ...dashboardHandlers,
  ...oauthHandlers,
  ...oauthConfigHandlers,
  ...dbAdminHandlers,
  ...dbAdminBackupsHandlers,
  ...opsOverviewHandlers,
  ...jobMonitorHandlers,
  ...opsHostHandlers,
  ...hostFileHandlers,
  ...apiTokensHandlers,
  ...tenantsHandlers,
  ...tenantPackagesHandlers,
  ...licensingHandlers,
  ...cacheHandlers,
  ...workflowExtraHandlers,
  ...workflowCategoriesHandlers,
  ...workflowDataSourcesHandlers,
  ...workflowConnectorsHandlers,
  ...workflowHandlers,
  ...workflowAttachmentHandlers,
  ...workflowFormsHandlers,
  ...workflowAutomationsHandlers,
  ...workflowEventSubscriptionsHandlers,
  ...workflowTriggerExecutionsHandlers,
  ...workflowHealthHandlers,
  ...bizLeaveHandlers,
  ...bizPayDemoHandlers,
  ...chatHandlers,
  ...chatBotsHandlers,
  ...channelsHandlers,
  ...tagsHandlers,
  ...rateLimitHandlers,
  ...retentionHandlers,
  ...emailTemplatesHandlers,
  ...emailSendLogsHandlers,
  ...smsConfigsHandlers,
  ...mpAccountsHandlers,
  ...mpTagsHandlers,
  ...mpFansHandlers,
  ...mpMessagesHandlers,
  ...mpAutoRepliesHandlers,
  ...mpMenuHandlers,
  ...mpMaterialsHandlers,
  ...mpDraftsHandlers,
  ...mpTemplatesHandlers,
  ...mpStatsHandlers,
  ...mpBroadcastsHandlers,
  ...mpQrcodesHandlers,
  ...mpKfAccountsHandlers,
  ...mpKfSessionsHandlers,
  ...mpConditionalMenusHandlers,
  ...mpSecurityHandlers,
  ...mpJsSdkHandlers,
  ...mpOAuthHandlers,
  ...smsTemplatesHandlers,
  ...smsSendLogsHandlers,
  ...inAppTemplatesHandlers,
  ...inAppMessagesHandlers,
  ...ipAccessLogsHandlers,
  ...dataMaskHandlers,
  ...dbQueryFavoritesHandlers,
  ...aiProvidersHandlers,
  ...aiConversationsHandlers,
  ...aiPromptTemplatesHandlers,
  ...aiUsageHandlers,
  ...aiExtrasHandlers,
  ...aiP3Handlers,
  ...userAiConfigHandlers,
  ...oauth2AppsHandlers,
  ...apiScopesHandlers,
  ...ratePlansHandlers,
  ...openPlatformHandlers,
  ...appWebhooksHandlers,
  ...developerAppsHandlers,
  ...oauth2AuthHandlers,
  ...samlIdpHandlers,
  ...userPermissionsHandlers,
  ...maintenanceHandlers,
  ...analyticsHandlers,
  ...frontendErrorsHandlers,
  ...exceptionLogHandlers,
  ...sessionReplaysHandlers,
  ...paymentHandlers,
  ...paymentExtHandlers,
  ...paymentJournalHandlers,
  ...paymentBExtHandlers,
  ...paymentContractHandlers,
  ...paymentDisputeHandlers,
  ...paymentRiskOpsHandlers,
  ...paymentPreauthHandlers,
  ...memberFrontHandlers,
  ...memberAdminHandlers,
  ...checkinHandlers,
  ...terminalSessionsHandlers,
  ...terminalFilesHandlers,
  ...portsHandlers,
  ...nginxSitesHandlers,
  ...firewallHandlers,
  ...reportPlatformHandlers,
  ...reportQualityCapacityHandlers,
  ...reportChatbiHandlers,
  ...reportFillHandlers,
  ...reportHandlers,
  ...decisionTablesHandlers,
  ...rulesP2Handlers,
  ...userFeedbacksHandlers,
  ...cmsStage5Handlers,
  ...cmsEditorialHandlers,
  ...cmsComponentHandlers,
  ...cmsTaxonomyHandlers,
  ...cmsContentCollectionHandlers,
  ...cmsMediaHandlers,
  ...cmsOperationsHandlers,
  ...cmsContentReviewHandlers,
  ...cmsPageQualityHandlers,
  ...cmsPagePresetHandlers,
  ...cmsConfigurationStateHandlers,
  ...cmsDeploymentRetentionHandlers,
  ...cmsDeliveryHandlers,
  ...cmsReleaseHandlers,
  ...cmsBlueprintHandlers,
  ...cmsStage4Handlers,
  ...cmsP6Handlers,
  ...cmsP3Handlers,
  ...cmsP2Handlers,
  ...cmsStage3Handlers,
  ...cmsHandlers,
  ...cmsStatsHandlers,
  ...cmsWidgetsHandlers,
  ...wikiHandlers,
  ...driveHandlers,
  ...appReleasesHandlers,
  ...deployHandlers,
  ...pushHandlers,
  ...broadcastHandlers,
  ...shortLinksHandlers,
  ...marketingHandlers,
  ...memberPaymentOrderHandlers,
  ...iotHandlers,
  ...traceHandlers,
  ...importJobsHandlers,
  ...entityRelationsHandlers,
  ...entityWatchesHandlers,
  ...entityTimelineHandlers,
  ...notificationPoliciesHandlers,
  ...notificationPreferencesHandlers,
  ...numberingHandlers,
  // 兜底 handler 必须放在最后：拦截所有未实现的 /api/* 请求，避免 dev:demo 下被代理到后端返回 401 跳转登录页
  ...accessGovernanceHandlers,
  ...fallbackHandlers,
];
