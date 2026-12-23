import { relations } from 'drizzle-orm';
import {
  paymentBankMatches,
  paymentReconAdjustments,
  paymentReconCaseEvents,
  paymentReconCases,
  paymentReconRuns,
  paymentStatementEntries,
  paymentStatementFiles,
  paymentStatementPeriods,
  paymentStatements,
} from '../payment-reconciliation';
import { users } from '../core';
import { fileStorageConfigs } from '../files';
import { asyncTasks } from '../tasks';
import { workflowInstances } from '../workflow';
import {
  paymentApps,
  paymentChannelAccounts,
  paymentChannelConfigs,
  paymentJournals,
  paymentOrders,
  paymentRefunds,
} from '../payment';

export const paymentStatementPeriodsRelations = relations(paymentStatementPeriods, ({ one, many }) => ({
  account: one(paymentChannelAccounts, {
    fields: [paymentStatementPeriods.accountId],
    references: [paymentChannelAccounts.id],
  }),
  task: one(asyncTasks, { fields: [paymentStatementPeriods.taskId], references: [asyncTasks.id] }),
  statements: many(paymentStatements),
  cases: many(paymentReconCases),
}));

export const paymentStatementsRelations = relations(paymentStatements, ({ one, many }) => ({
  period: one(paymentStatementPeriods, {
    fields: [paymentStatements.periodId],
    references: [paymentStatementPeriods.id],
  }),
  files: many(paymentStatementFiles),
  entries: many(paymentStatementEntries),
  runs: many(paymentReconRuns),
}));

export const paymentStatementFilesRelations = relations(paymentStatementFiles, ({ one }) => ({
  statement: one(paymentStatements, {
    fields: [paymentStatementFiles.statementId],
    references: [paymentStatements.id],
  }),
  storageConfig: one(fileStorageConfigs, {
    fields: [paymentStatementFiles.storageConfigId],
    references: [fileStorageConfigs.id],
  }),
}));

export const paymentStatementEntriesRelations = relations(paymentStatementEntries, ({ one, many }) => ({
  statement: one(paymentStatements, {
    fields: [paymentStatementEntries.statementId],
    references: [paymentStatements.id],
  }),
  application: one(paymentApps, { fields: [paymentStatementEntries.applicationId], references: [paymentApps.id] }),
  bankMatches: many(paymentBankMatches, { relationName: 'reconBankEntry' }),
  settlementMatches: many(paymentBankMatches, { relationName: 'reconSettlementEntry' }),
}));

export const paymentReconRunsRelations = relations(paymentReconRuns, ({ one, many }) => ({
  statement: one(paymentStatements, { fields: [paymentReconRuns.statementId], references: [paymentStatements.id] }),
  task: one(asyncTasks, { fields: [paymentReconRuns.taskId], references: [asyncTasks.id] }),
  cases: many(paymentReconCases),
}));

export const paymentReconCasesRelations = relations(paymentReconCases, ({ one, many }) => ({
  account: one(paymentChannelAccounts, {
    fields: [paymentReconCases.accountId],
    references: [paymentChannelAccounts.id],
  }),
  period: one(paymentStatementPeriods, {
    fields: [paymentReconCases.periodId],
    references: [paymentStatementPeriods.id],
  }),
  lastRun: one(paymentReconRuns, { fields: [paymentReconCases.lastRunId], references: [paymentReconRuns.id] }),
  application: one(paymentApps, { fields: [paymentReconCases.applicationId], references: [paymentApps.id] }),
  order: one(paymentOrders, { fields: [paymentReconCases.orderId], references: [paymentOrders.id] }),
  refund: one(paymentRefunds, { fields: [paymentReconCases.refundId], references: [paymentRefunds.id] }),
  assignee: one(users, { fields: [paymentReconCases.assignedTo], references: [users.id] }),
  events: many(paymentReconCaseEvents),
  adjustments: many(paymentReconAdjustments),
}));

export const paymentReconCaseEventsRelations = relations(paymentReconCaseEvents, ({ one }) => ({
  case: one(paymentReconCases, { fields: [paymentReconCaseEvents.caseId], references: [paymentReconCases.id] }),
  actor: one(users, { fields: [paymentReconCaseEvents.actorId], references: [users.id] }),
}));

export const paymentReconAdjustmentsRelations = relations(paymentReconAdjustments, ({ one, many }) => ({
  case: one(paymentReconCases, { fields: [paymentReconAdjustments.caseId], references: [paymentReconCases.id] }),
  application: one(paymentApps, { fields: [paymentReconAdjustments.applicationId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentReconAdjustments.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  workflowInstance: one(workflowInstances, {
    fields: [paymentReconAdjustments.workflowInstanceId],
    references: [workflowInstances.id],
  }),
  journal: one(paymentJournals, { fields: [paymentReconAdjustments.journalId], references: [paymentJournals.id] }),
  applicant: one(users, {
    fields: [paymentReconAdjustments.applicantId],
    references: [users.id],
    relationName: 'reconAdjustmentApplicant',
  }),
  approver: one(users, {
    fields: [paymentReconAdjustments.approverId],
    references: [users.id],
    relationName: 'reconAdjustmentApprover',
  }),
  reversalOf: one(paymentReconAdjustments, {
    fields: [paymentReconAdjustments.reversalOfId],
    references: [paymentReconAdjustments.id],
    relationName: 'reconAdjustmentReversal',
  }),
  reversals: many(paymentReconAdjustments, { relationName: 'reconAdjustmentReversal' }),
}));

export const paymentBankMatchesRelations = relations(paymentBankMatches, ({ one }) => ({
  account: one(paymentChannelAccounts, {
    fields: [paymentBankMatches.accountId],
    references: [paymentChannelAccounts.id],
  }),
  bankEntry: one(paymentStatementEntries, {
    fields: [paymentBankMatches.bankEntryId],
    references: [paymentStatementEntries.id],
    relationName: 'reconBankEntry',
  }),
  settlementEntry: one(paymentStatementEntries, {
    fields: [paymentBankMatches.settlementEntryId],
    references: [paymentStatementEntries.id],
    relationName: 'reconSettlementEntry',
  }),
}));
