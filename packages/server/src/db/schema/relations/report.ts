import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { asyncTasks } from '../tasks';
import {
  reportAlertRules,
  reportDashboardCategories,
  reportDashboardComments,
  reportDashboardEmbedTokens,
  reportDashboards,
  reportDashboardShares,
  reportDashboardSubscriptions,
  reportDashboardVersions,
  reportDatasetExecutionLogs,
  reportDatasets,
  reportDatasources,
  reportDeliveryAttempts,
  reportDeliveryRuns,
  reportFolders,
  reportPrintTemplates,
  reportShareAccessLogs,
} from '../report';
import {
  reportAssetTemplates,
  reportChatbiSessions,
  reportDqAnomalies,
  reportDqRules,
  reportDqRuns,
  reportDqScores,
  reportFillRecords,
  reportFillTemplates,
  reportMaterializationSnapshots,
  reportMetrics,
  reportQueryCostLogs,
  reportSlaRules,
  reportSlaViolations,
} from '../report-platform';

export const reportPrintTemplatesRelations = relations(reportPrintTemplates, ({ one }) => ({
  dataset: one(reportDatasets, { fields: [reportPrintTemplates.datasetId], references: [reportDatasets.id] }),
  tenant: one(tenants, { fields: [reportPrintTemplates.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportPrintTemplates.folderId], references: [reportFolders.id] }),
  owner: one(users, {
    fields: [reportPrintTemplates.ownerId],
    references: [users.id],
    relationName: 'reportPrintTemplateOwner',
  }),
}));

export const reportAlertRulesRelations = relations(reportAlertRules, ({ one, many }) => ({
  dataset: one(reportDatasets, { fields: [reportAlertRules.datasetId], references: [reportDatasets.id] }),
  metric: one(reportMetrics, { fields: [reportAlertRules.metricId], references: [reportMetrics.id] }),
  deliveryRuns: many(reportDeliveryRuns),
}));

export const reportDashboardCommentsRelations = relations(reportDashboardComments, ({ one, many }) => ({
  dashboard: one(reportDashboards, {
    fields: [reportDashboardComments.dashboardId],
    references: [reportDashboards.id],
  }),
  user: one(users, { fields: [reportDashboardComments.userId], references: [users.id] }),
  parent: one(reportDashboardComments, {
    fields: [reportDashboardComments.parentId],
    references: [reportDashboardComments.id],
    relationName: 'reportDashboardCommentReplies',
  }),
  replies: many(reportDashboardComments, { relationName: 'reportDashboardCommentReplies' }),
  resolvedByUser: one(users, {
    fields: [reportDashboardComments.resolvedBy],
    references: [users.id],
    relationName: 'reportDashboardCommentResolvedBy',
  }),
  deletedByUser: one(users, {
    fields: [reportDashboardComments.deletedBy],
    references: [users.id],
    relationName: 'reportDashboardCommentDeletedBy',
  }),
}));

export const reportFoldersRelations = relations(reportFolders, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportFolders.tenantId], references: [tenants.id] }),
  owner: one(users, { fields: [reportFolders.ownerId], references: [users.id], relationName: 'reportFolderOwner' }),
  parent: one(reportFolders, {
    fields: [reportFolders.parentId],
    references: [reportFolders.id],
    relationName: 'reportFolderChildren',
  }),
  children: many(reportFolders, { relationName: 'reportFolderChildren' }),
  datasources: many(reportDatasources),
  datasets: many(reportDatasets),
  dashboards: many(reportDashboards),
  printTemplates: many(reportPrintTemplates),
  metrics: many(reportMetrics),
  assetTemplates: many(reportAssetTemplates),
  fillTemplates: many(reportFillTemplates),
}));

export const reportDatasourcesRelations = relations(reportDatasources, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportDatasources.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportDatasources.folderId], references: [reportFolders.id] }),
  owner: one(users, {
    fields: [reportDatasources.ownerId],
    references: [users.id],
    relationName: 'reportDatasourceOwner',
  }),
  datasets: many(reportDatasets),
  executionLogs: many(reportDatasetExecutionLogs),
  queryCostLogs: many(reportQueryCostLogs),
  chatbiSessions: many(reportChatbiSessions),
}));

export const reportDatasetsRelations = relations(reportDatasets, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportDatasets.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportDatasets.folderId], references: [reportFolders.id] }),
  owner: one(users, { fields: [reportDatasets.ownerId], references: [users.id], relationName: 'reportDatasetOwner' }),
  datasource: one(reportDatasources, { fields: [reportDatasets.datasourceId], references: [reportDatasources.id] }),
  executionLogs: many(reportDatasetExecutionLogs),
  deliveryRuns: many(reportDeliveryRuns),
  metrics: many(reportMetrics),
  dqRules: many(reportDqRules),
  dqRuns: many(reportDqRuns),
  dqScores: many(reportDqScores),
  dqAnomalies: many(reportDqAnomalies),
  materializationSnapshots: many(reportMaterializationSnapshots),
  queryCostLogs: many(reportQueryCostLogs),
  slaRules: many(reportSlaRules),
  slaViolations: many(reportSlaViolations),
  chatbiSessions: many(reportChatbiSessions),
  generatedFillRecords: many(reportFillRecords),
}));

export const reportDatasetExecutionLogsRelations = relations(reportDatasetExecutionLogs, ({ one }) => ({
  dataset: one(reportDatasets, { fields: [reportDatasetExecutionLogs.datasetId], references: [reportDatasets.id] }),
  datasource: one(reportDatasources, {
    fields: [reportDatasetExecutionLogs.datasourceId],
    references: [reportDatasources.id],
  }),
  user: one(users, { fields: [reportDatasetExecutionLogs.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [reportDatasetExecutionLogs.tenantId], references: [tenants.id] }),
}));

export const reportDashboardsRelations = relations(reportDashboards, ({ one, many }) => ({
  tenant: one(tenants, { fields: [reportDashboards.tenantId], references: [tenants.id] }),
  folder: one(reportFolders, { fields: [reportDashboards.folderId], references: [reportFolders.id] }),
  owner: one(users, {
    fields: [reportDashboards.ownerId],
    references: [users.id],
    relationName: 'reportDashboardOwner',
  }),
  category: one(reportDashboardCategories, {
    fields: [reportDashboards.categoryId],
    references: [reportDashboardCategories.id],
  }),
  publishedByUser: one(users, { fields: [reportDashboards.publishedBy], references: [users.id] }),
  versions: many(reportDashboardVersions),
  shares: many(reportDashboardShares),
  embedTokens: many(reportDashboardEmbedTokens),
  subscriptions: many(reportDashboardSubscriptions),
  deliveryRuns: many(reportDeliveryRuns),
}));

export const reportDashboardVersionsRelations = relations(reportDashboardVersions, ({ one }) => ({
  dashboard: one(reportDashboards, {
    fields: [reportDashboardVersions.dashboardId],
    references: [reportDashboards.id],
  }),
}));

export const reportDashboardSharesRelations = relations(reportDashboardShares, ({ one, many }) => ({
  dashboard: one(reportDashboards, { fields: [reportDashboardShares.dashboardId], references: [reportDashboards.id] }),
  accessLogs: many(reportShareAccessLogs),
}));

export const reportDashboardEmbedTokensRelations = relations(reportDashboardEmbedTokens, ({ one }) => ({
  dashboard: one(reportDashboards, {
    fields: [reportDashboardEmbedTokens.dashboardId],
    references: [reportDashboards.id],
  }),
}));

export const reportShareAccessLogsRelations = relations(reportShareAccessLogs, ({ one }) => ({
  share: one(reportDashboardShares, {
    fields: [reportShareAccessLogs.shareId],
    references: [reportDashboardShares.id],
  }),
}));

export const reportDashboardSubscriptionsRelations = relations(reportDashboardSubscriptions, ({ one, many }) => ({
  dashboard: one(reportDashboards, {
    fields: [reportDashboardSubscriptions.dashboardId],
    references: [reportDashboards.id],
  }),
  deliveryRuns: many(reportDeliveryRuns),
}));

export const reportDeliveryRunsRelations = relations(reportDeliveryRuns, ({ one, many }) => ({
  task: one(asyncTasks, { fields: [reportDeliveryRuns.taskId], references: [asyncTasks.id] }),
  tenant: one(tenants, { fields: [reportDeliveryRuns.tenantId], references: [tenants.id] }),
  subscription: one(reportDashboardSubscriptions, {
    fields: [reportDeliveryRuns.subscriptionId],
    references: [reportDashboardSubscriptions.id],
  }),
  alertRule: one(reportAlertRules, { fields: [reportDeliveryRuns.alertRuleId], references: [reportAlertRules.id] }),
  dashboard: one(reportDashboards, { fields: [reportDeliveryRuns.dashboardId], references: [reportDashboards.id] }),
  dataset: one(reportDatasets, { fields: [reportDeliveryRuns.datasetId], references: [reportDatasets.id] }),
  acknowledgedUser: one(users, {
    fields: [reportDeliveryRuns.acknowledgedBy],
    references: [users.id],
    relationName: 'reportDeliveryAcknowledgedBy',
  }),
  requestedUser: one(users, {
    fields: [reportDeliveryRuns.requestedBy],
    references: [users.id],
    relationName: 'reportDeliveryRequestedBy',
  }),
  attempts: many(reportDeliveryAttempts),
}));

export const reportDeliveryAttemptsRelations = relations(reportDeliveryAttempts, ({ one }) => ({
  tenant: one(tenants, { fields: [reportDeliveryAttempts.tenantId], references: [tenants.id] }),
  run: one(reportDeliveryRuns, { fields: [reportDeliveryAttempts.runId], references: [reportDeliveryRuns.id] }),
}));
