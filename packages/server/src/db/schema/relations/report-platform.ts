import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { managedFiles } from '../files';
import { asyncTasks } from '../tasks';
import { workflowDefinitions, workflowInstances } from '../workflow';
import { reportAlertRules, reportDatasets, reportDatasources, reportFolders } from '../report';
import {
  reportAssetTemplates,
  reportAssetUsageLogs,
  reportChatbiMessages,
  reportChatbiSessions,
  reportDeprecationNotices,
  reportDqAnomalies,
  reportDqRules,
  reportDqRuns,
  reportDqScores,
  reportEnvironmentPromotions,
  reportEnvironments,
  reportFillRecords,
  reportFillTemplates,
  reportMaterializationSnapshots,
  reportMetrics,
  reportPublishApprovals,
  reportQueryCostLogs,
  reportQueryQuotas,
  reportResourceAcls,
  reportResourceTransfers,
  reportSlaRules,
  reportSlaViolations,
} from '../report-platform';

export const reportMetricsRelations = relations(reportMetrics, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportMetrics.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportMetrics.folderId], references: [reportFolders.id] }),
  owner: one(users, { fields: [reportMetrics.ownerId], references: [users.id], relationName: 'reportMetricOwner' }),
  dataset: one(reportDatasets, { fields: [reportMetrics.datasetId], references: [reportDatasets.id] }),
  publishedByUser: one(users, {
    fields: [reportMetrics.publishedBy],
    references: [users.id],
    relationName: 'reportMetricPublishedBy',
  }),
  deprecatedByUser: one(users, {
    fields: [reportMetrics.deprecatedBy],
    references: [users.id],
    relationName: 'reportMetricDeprecatedBy',
  }),
  alertRules: many(reportAlertRules),
}));

export const reportResourceAclsRelations = relations(reportResourceAcls, ({ one }) => ({
  tenant: one(tenants, { fields: [reportResourceAcls.tenantId], references: [tenants.id] }),
  grantedByUser: one(users, {
    fields: [reportResourceAcls.grantedBy],
    references: [users.id],
    relationName: 'reportAclGrantedBy',
  }),
}));

export const reportPublishApprovalsRelations = relations(reportPublishApprovals, ({ one }) => ({
  tenant: one(tenants, { fields: [reportPublishApprovals.tenantId], references: [tenants.id] }),
  requestedByUser: one(users, {
    fields: [reportPublishApprovals.requestedBy],
    references: [users.id],
    relationName: 'reportApprovalRequestedBy',
  }),
  decidedByUser: one(users, {
    fields: [reportPublishApprovals.decidedBy],
    references: [users.id],
    relationName: 'reportApprovalDecidedBy',
  }),
}));

export const reportResourceTransfersRelations = relations(reportResourceTransfers, ({ one }) => ({
  tenant: one(tenants, { fields: [reportResourceTransfers.tenantId], references: [tenants.id] }),
  fromOwner: one(users, {
    fields: [reportResourceTransfers.fromOwnerId],
    references: [users.id],
    relationName: 'reportTransferFromOwner',
  }),
  toOwner: one(users, {
    fields: [reportResourceTransfers.toOwnerId],
    references: [users.id],
    relationName: 'reportTransferToOwner',
  }),
  requestedByUser: one(users, {
    fields: [reportResourceTransfers.requestedBy],
    references: [users.id],
    relationName: 'reportTransferRequestedBy',
  }),
  decidedByUser: one(users, {
    fields: [reportResourceTransfers.decidedBy],
    references: [users.id],
    relationName: 'reportTransferDecidedBy',
  }),
}));

export const reportEnvironmentsRelations = relations(reportEnvironments, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportEnvironments.tenantId], references: [tenants.id] }),
  sourcePromotions: many(reportEnvironmentPromotions, { relationName: 'reportPromotionSourceEnvironment' }),
  targetPromotions: many(reportEnvironmentPromotions, { relationName: 'reportPromotionTargetEnvironment' }),
}));

export const reportEnvironmentPromotionsRelations = relations(reportEnvironmentPromotions, ({ one }) => ({
  tenant: one(tenants, { fields: [reportEnvironmentPromotions.tenantId], references: [tenants.id] }),
  sourceEnvironment: one(reportEnvironments, {
    fields: [reportEnvironmentPromotions.sourceEnvironmentId],
    references: [reportEnvironments.id],
    relationName: 'reportPromotionSourceEnvironment',
  }),
  targetEnvironment: one(reportEnvironments, {
    fields: [reportEnvironmentPromotions.targetEnvironmentId],
    references: [reportEnvironments.id],
    relationName: 'reportPromotionTargetEnvironment',
  }),
  requestedByUser: one(users, {
    fields: [reportEnvironmentPromotions.requestedBy],
    references: [users.id],
    relationName: 'reportPromotionRequestedBy',
  }),
  approvedByUser: one(users, {
    fields: [reportEnvironmentPromotions.approvedBy],
    references: [users.id],
    relationName: 'reportPromotionApprovedBy',
  }),
  deployedByUser: one(users, {
    fields: [reportEnvironmentPromotions.deployedBy],
    references: [users.id],
    relationName: 'reportPromotionDeployedBy',
  }),
}));

export const reportDqRulesRelations = relations(reportDqRules, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportDqRules.tenantId], references: [tenants.id] }),
  dataset: one(reportDatasets, { fields: [reportDqRules.datasetId], references: [reportDatasets.id] }),
  runs: many(reportDqRuns),
  anomalies: many(reportDqAnomalies),
}));

export const reportDqRunsRelations = relations(reportDqRuns, ({ one, many }) => ({
  task: one(asyncTasks, { fields: [reportDqRuns.taskId], references: [asyncTasks.id] }),
  tenant: one(tenants, { fields: [reportDqRuns.tenantId], references: [tenants.id] }),
  rule: one(reportDqRules, { fields: [reportDqRuns.ruleId], references: [reportDqRules.id] }),
  dataset: one(reportDatasets, { fields: [reportDqRuns.datasetId], references: [reportDatasets.id] }),
  requestedByUser: one(users, {
    fields: [reportDqRuns.requestedBy],
    references: [users.id],
    relationName: 'reportDqRunRequestedBy',
  }),
  anomalies: many(reportDqAnomalies),
}));

export const reportDqScoresRelations = relations(reportDqScores, ({ one }) => ({
  tenant: one(tenants, { fields: [reportDqScores.tenantId], references: [tenants.id] }),
  dataset: one(reportDatasets, { fields: [reportDqScores.datasetId], references: [reportDatasets.id] }),
}));

export const reportDqAnomaliesRelations = relations(reportDqAnomalies, ({ one }) => ({
  tenant: one(tenants, { fields: [reportDqAnomalies.tenantId], references: [tenants.id] }),
  dataset: one(reportDatasets, { fields: [reportDqAnomalies.datasetId], references: [reportDatasets.id] }),
  rule: one(reportDqRules, { fields: [reportDqAnomalies.ruleId], references: [reportDqRules.id] }),
  run: one(reportDqRuns, { fields: [reportDqAnomalies.runId], references: [reportDqRuns.id] }),
  acknowledgedByUser: one(users, {
    fields: [reportDqAnomalies.acknowledgedBy],
    references: [users.id],
    relationName: 'reportDqAnomalyAcknowledgedBy',
  }),
  resolvedByUser: one(users, {
    fields: [reportDqAnomalies.resolvedBy],
    references: [users.id],
    relationName: 'reportDqAnomalyResolvedBy',
  }),
}));

export const reportMaterializationSnapshotsRelations = relations(reportMaterializationSnapshots, ({ one }) => ({
  tenant: one(tenants, { fields: [reportMaterializationSnapshots.tenantId], references: [tenants.id] }),
  dataset: one(reportDatasets, { fields: [reportMaterializationSnapshots.datasetId], references: [reportDatasets.id] }),
  file: one(managedFiles, { fields: [reportMaterializationSnapshots.fileId], references: [managedFiles.id] }),
}));

export const reportQueryQuotasRelations = relations(reportQueryQuotas, ({ one }) => ({
  tenant: one(tenants, { fields: [reportQueryQuotas.tenantId], references: [tenants.id] }),
  user: one(users, {
    fields: [reportQueryQuotas.userId],
    references: [users.id],
    relationName: 'reportQueryQuotaUser',
  }),
}));

export const reportQueryCostLogsRelations = relations(reportQueryCostLogs, ({ one }) => ({
  tenant: one(tenants, { fields: [reportQueryCostLogs.tenantId], references: [tenants.id] }),
  user: one(users, {
    fields: [reportQueryCostLogs.userId],
    references: [users.id],
    relationName: 'reportQueryCostUser',
  }),
  dataset: one(reportDatasets, { fields: [reportQueryCostLogs.datasetId], references: [reportDatasets.id] }),
  datasource: one(reportDatasources, {
    fields: [reportQueryCostLogs.datasourceId],
    references: [reportDatasources.id],
  }),
}));

export const reportSlaRulesRelations = relations(reportSlaRules, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportSlaRules.tenantId], references: [tenants.id] }),
  dataset: one(reportDatasets, { fields: [reportSlaRules.datasetId], references: [reportDatasets.id] }),
  violations: many(reportSlaViolations),
}));

export const reportSlaViolationsRelations = relations(reportSlaViolations, ({ one }) => ({
  tenant: one(tenants, { fields: [reportSlaViolations.tenantId], references: [tenants.id] }),
  rule: one(reportSlaRules, { fields: [reportSlaViolations.ruleId], references: [reportSlaRules.id] }),
  dataset: one(reportDatasets, { fields: [reportSlaViolations.datasetId], references: [reportDatasets.id] }),
  acknowledgedByUser: one(users, {
    fields: [reportSlaViolations.acknowledgedBy],
    references: [users.id],
    relationName: 'reportSlaViolationAcknowledgedBy',
  }),
  resolvedByUser: one(users, {
    fields: [reportSlaViolations.resolvedBy],
    references: [users.id],
    relationName: 'reportSlaViolationResolvedBy',
  }),
}));

export const reportAssetUsageLogsRelations = relations(reportAssetUsageLogs, ({ one }) => ({
  tenant: one(tenants, { fields: [reportAssetUsageLogs.tenantId], references: [tenants.id] }),
  user: one(users, {
    fields: [reportAssetUsageLogs.userId],
    references: [users.id],
    relationName: 'reportAssetUsageUser',
  }),
}));

export const reportDeprecationNoticesRelations = relations(reportDeprecationNotices, ({ one }) => ({
  tenant: one(tenants, { fields: [reportDeprecationNotices.tenantId], references: [tenants.id] }),
  publishedByUser: one(users, {
    fields: [reportDeprecationNotices.publishedBy],
    references: [users.id],
    relationName: 'reportDeprecationPublishedBy',
  }),
}));

export const reportAssetTemplatesRelations = relations(reportAssetTemplates, ({ one }) => ({
  tenant: one(tenants, { fields: [reportAssetTemplates.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportAssetTemplates.folderId], references: [reportFolders.id] }),
  owner: one(users, {
    fields: [reportAssetTemplates.ownerId],
    references: [users.id],
    relationName: 'reportAssetTemplateOwner',
  }),
  previewFile: one(managedFiles, { fields: [reportAssetTemplates.previewFileId], references: [managedFiles.id] }),
}));

export const reportChatbiSessionsRelations = relations(reportChatbiSessions, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportChatbiSessions.tenantId], references: [tenants.id] }),
  user: one(users, {
    fields: [reportChatbiSessions.userId],
    references: [users.id],
    relationName: 'reportChatbiSessionUser',
  }),
  datasource: one(reportDatasources, {
    fields: [reportChatbiSessions.datasourceId],
    references: [reportDatasources.id],
  }),
  dataset: one(reportDatasets, { fields: [reportChatbiSessions.datasetId], references: [reportDatasets.id] }),
  messages: many(reportChatbiMessages),
}));

export const reportChatbiMessagesRelations = relations(reportChatbiMessages, ({ one }) => ({
  tenant: one(tenants, { fields: [reportChatbiMessages.tenantId], references: [tenants.id] }),
  session: one(reportChatbiSessions, {
    fields: [reportChatbiMessages.sessionId],
    references: [reportChatbiSessions.id],
  }),
  user: one(users, {
    fields: [reportChatbiMessages.userId],
    references: [users.id],
    relationName: 'reportChatbiMessageUser',
  }),
}));

export const reportFillTemplatesRelations = relations(reportFillTemplates, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportFillTemplates.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportFillTemplates.folderId], references: [reportFolders.id] }),
  owner: one(users, {
    fields: [reportFillTemplates.ownerId],
    references: [users.id],
    relationName: 'reportFillTemplateOwner',
  }),
  workflowDefinition: one(workflowDefinitions, {
    fields: [reportFillTemplates.workflowDefinitionId],
    references: [workflowDefinitions.id],
  }),
  publishedByUser: one(users, {
    fields: [reportFillTemplates.publishedBy],
    references: [users.id],
    relationName: 'reportFillTemplatePublishedBy',
  }),
  generatedDataset: one(reportDatasets, {
    fields: [reportFillTemplates.generatedDatasetId],
    references: [reportDatasets.id],
  }),
  records: many(reportFillRecords),
}));

export const reportFillRecordsRelations = relations(reportFillRecords, ({ one }) => ({
  tenant: one(tenants, { fields: [reportFillRecords.tenantId], references: [tenants.id] }),
  template: one(reportFillTemplates, { fields: [reportFillRecords.templateId], references: [reportFillTemplates.id] }),
  submitter: one(users, {
    fields: [reportFillRecords.submitterId],
    references: [users.id],
    relationName: 'reportFillRecordSubmitter',
  }),
  reviewedByUser: one(users, {
    fields: [reportFillRecords.reviewedBy],
    references: [users.id],
    relationName: 'reportFillRecordReviewedBy',
  }),
  workflowInstance: one(workflowInstances, {
    fields: [reportFillRecords.workflowInstanceId],
    references: [workflowInstances.id],
  }),
  generatedDataset: one(reportDatasets, {
    fields: [reportFillRecords.generatedDatasetId],
    references: [reportDatasets.id],
  }),
}));
