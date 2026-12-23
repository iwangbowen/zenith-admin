import { relations } from 'drizzle-orm';
import { paymentBankMatches, paymentReconCases, paymentStatementPeriods } from '../payment-reconciliation';
import { users } from '../core';
import {
  paymentApps,
  paymentCashierSessions,
  paymentChannelAccounts,
  paymentChannelCredentialVersions,
  paymentChannelConfigs,
  paymentContracts,
  paymentDeductPlans,
  paymentDisputeReplies,
  paymentDisputes,
  paymentFundReservations,
  paymentIntents,
  paymentJournalLines,
  paymentJournals,
  paymentLedgerAccounts,
  paymentLinkRedemptions,
  paymentLinks,
  paymentOrders,
  paymentPreauths,
  paymentRefunds,
  paymentRiskHits,
  paymentRiskReviews,
  paymentRiskRules,
  paymentSettlementBatches,
  paymentSettlementItems,
  paymentSharingOrders,
  paymentSharingReceivers,
  paymentSharingReversals,
  paymentTransfers,
} from '../payment';
import { oauth2Clients } from '../open-platform';

export const paymentChannelAccountsRelations = relations(paymentChannelAccounts, ({ many }) => ({
  configs: many(paymentChannelConfigs),
  orders: many(paymentOrders),
  refunds: many(paymentRefunds),
  journals: many(paymentJournals),
  ledgerAccounts: many(paymentLedgerAccounts),
  settlements: many(paymentSettlementBatches),
  statementPeriods: many(paymentStatementPeriods),
  reconCases: many(paymentReconCases),
  bankMatches: many(paymentBankMatches),
}));

export const paymentChannelCredentialVersionsRelations = relations(paymentChannelCredentialVersions, ({ one }) => ({
  config: one(paymentChannelConfigs, {
    fields: [paymentChannelCredentialVersions.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentChannelCredentialVersions.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
}));

export const paymentChannelConfigsRelations = relations(paymentChannelConfigs, ({ one, many }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentChannelConfigs.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  credentialVersions: many(paymentChannelCredentialVersions),
  orders: many(paymentOrders),
  ledgerAccounts: many(paymentLedgerAccounts),
  journals: many(paymentJournals),
  fundReservations: many(paymentFundReservations),
}));

export const paymentIntentsRelations = relations(paymentIntents, ({ one, many }) => ({
  application: one(paymentApps, { fields: [paymentIntents.appId], references: [paymentApps.id] }),
  attempts: many(paymentOrders),
}));

export const paymentOrdersRelations = relations(paymentOrders, ({ one, many }) => ({
  intent: one(paymentIntents, { fields: [paymentOrders.intentId], references: [paymentIntents.id] }),
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentOrders.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentOrders.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  user: one(users, { fields: [paymentOrders.userId], references: [users.id] }),
  refunds: many(paymentRefunds),
}));

export const paymentRefundsRelations = relations(paymentRefunds, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentRefunds.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  order: one(paymentOrders, { fields: [paymentRefunds.orderId], references: [paymentOrders.id] }),
}));

export const paymentSharingReceiversRelations = relations(paymentSharingReceivers, ({ many }) => ({
  sharingOrders: many(paymentSharingOrders),
}));

export const paymentSharingOrdersRelations = relations(paymentSharingOrders, ({ one, many }) => ({
  receiver: one(paymentSharingReceivers, {
    fields: [paymentSharingOrders.receiverId],
    references: [paymentSharingReceivers.id],
  }),
  reversals: many(paymentSharingReversals),
}));

export const paymentSharingReversalsRelations = relations(paymentSharingReversals, ({ one }) => ({
  sharingOrder: one(paymentSharingOrders, {
    fields: [paymentSharingReversals.sharingOrderId],
    references: [paymentSharingOrders.id],
  }),
}));

export const paymentTransfersRelations = relations(paymentTransfers, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentTransfers.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  app: one(paymentApps, { fields: [paymentTransfers.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentTransfers.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  fundReservation: one(paymentFundReservations, {
    fields: [paymentTransfers.fundReservationId],
    references: [paymentFundReservations.id],
  }),
  operator: one(users, { fields: [paymentTransfers.operatorId], references: [users.id] }),
}));

export const paymentAppsRelations = relations(paymentApps, ({ one, many }) => ({
  openClient: one(oauth2Clients, {
    fields: [paymentApps.openClientId],
    references: [oauth2Clients.id],
    relationName: 'paymentAppOpenClient',
  }),
  wechatConfig: one(paymentChannelConfigs, {
    fields: [paymentApps.wechatConfigId],
    references: [paymentChannelConfigs.id],
    relationName: 'appWechatConfig',
  }),
  alipayConfig: one(paymentChannelConfigs, {
    fields: [paymentApps.alipayConfigId],
    references: [paymentChannelConfigs.id],
    relationName: 'appAlipayConfig',
  }),
  unionpayConfig: one(paymentChannelConfigs, {
    fields: [paymentApps.unionpayConfigId],
    references: [paymentChannelConfigs.id],
    relationName: 'appUnionpayConfig',
  }),
  ledgerAccounts: many(paymentLedgerAccounts),
  journals: many(paymentJournals),
  fundReservations: many(paymentFundReservations),
  riskReviews: many(paymentRiskReviews),
  cashierSessions: many(paymentCashierSessions),
  contracts: many(paymentContracts),
  preauths: many(paymentPreauths),
}));

export const paymentLedgerAccountsRelations = relations(paymentLedgerAccounts, ({ one, many }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentLedgerAccounts.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  app: one(paymentApps, { fields: [paymentLedgerAccounts.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentLedgerAccounts.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  lines: many(paymentJournalLines),
  reservations: many(paymentFundReservations),
}));

export const paymentJournalsRelations = relations(paymentJournals, ({ one, many }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentJournals.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  app: one(paymentApps, { fields: [paymentJournals.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentJournals.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  reversalOf: one(paymentJournals, {
    fields: [paymentJournals.reversalOfJournalId],
    references: [paymentJournals.id],
    relationName: 'paymentJournalReversal',
  }),
  reversals: many(paymentJournals, { relationName: 'paymentJournalReversal' }),
  lines: many(paymentJournalLines),
}));

export const paymentJournalLinesRelations = relations(paymentJournalLines, ({ one, many }) => ({
  journal: one(paymentJournals, { fields: [paymentJournalLines.journalId], references: [paymentJournals.id] }),
  account: one(paymentLedgerAccounts, {
    fields: [paymentJournalLines.accountId],
    references: [paymentLedgerAccounts.id],
  }),
  settlementItems: many(paymentSettlementItems),
}));

export const paymentFundReservationsRelations = relations(paymentFundReservations, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentFundReservations.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  account: one(paymentLedgerAccounts, {
    fields: [paymentFundReservations.accountId],
    references: [paymentLedgerAccounts.id],
  }),
  app: one(paymentApps, { fields: [paymentFundReservations.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentFundReservations.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
}));

export const paymentSettlementBatchesRelations = relations(paymentSettlementBatches, ({ one, many }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentSettlementBatches.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  app: one(paymentApps, { fields: [paymentSettlementBatches.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentSettlementBatches.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  items: many(paymentSettlementItems),
}));

export const paymentSettlementItemsRelations = relations(paymentSettlementItems, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentSettlementItems.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  batch: one(paymentSettlementBatches, {
    fields: [paymentSettlementItems.batchId],
    references: [paymentSettlementBatches.id],
  }),
  journalLine: one(paymentJournalLines, {
    fields: [paymentSettlementItems.journalLineId],
    references: [paymentJournalLines.id],
  }),
  app: one(paymentApps, { fields: [paymentSettlementItems.appId], references: [paymentApps.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentSettlementItems.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
}));

export const paymentLinksRelations = relations(paymentLinks, ({ one, many }) => ({
  app: one(paymentApps, { fields: [paymentLinks.appId], references: [paymentApps.id] }),
  redemptions: many(paymentLinkRedemptions),
  cashierSessions: many(paymentCashierSessions),
}));

export const paymentLinkRedemptionsRelations = relations(paymentLinkRedemptions, ({ one }) => ({
  link: one(paymentLinks, { fields: [paymentLinkRedemptions.linkId], references: [paymentLinks.id] }),
}));

export const paymentCashierSessionsRelations = relations(paymentCashierSessions, ({ one }) => ({
  link: one(paymentLinks, { fields: [paymentCashierSessions.linkId], references: [paymentLinks.id] }),
  app: one(paymentApps, { fields: [paymentCashierSessions.appId], references: [paymentApps.id] }),
  order: one(paymentOrders, { fields: [paymentCashierSessions.orderNo], references: [paymentOrders.orderNo] }),
}));

export const paymentDeductPlansRelations = relations(paymentDeductPlans, ({ many }) => ({
  contracts: many(paymentContracts),
}));

export const paymentContractsRelations = relations(paymentContracts, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentContracts.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  plan: one(paymentDeductPlans, { fields: [paymentContracts.planId], references: [paymentDeductPlans.id] }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentContracts.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  app: one(paymentApps, { fields: [paymentContracts.appId], references: [paymentApps.id] }),
}));

export const paymentPreauthsRelations = relations(paymentPreauths, ({ one }) => ({
  channelAccount: one(paymentChannelAccounts, {
    fields: [paymentPreauths.channelAccountId],
    references: [paymentChannelAccounts.id],
  }),
  channelConfig: one(paymentChannelConfigs, {
    fields: [paymentPreauths.channelConfigId],
    references: [paymentChannelConfigs.id],
  }),
  app: one(paymentApps, { fields: [paymentPreauths.appId], references: [paymentApps.id] }),
  operator: one(users, { fields: [paymentPreauths.operatorId], references: [users.id] }),
}));

export const paymentDisputesRelations = relations(paymentDisputes, ({ many }) => ({
  replies: many(paymentDisputeReplies),
}));

export const paymentDisputeRepliesRelations = relations(paymentDisputeReplies, ({ one }) => ({
  dispute: one(paymentDisputes, { fields: [paymentDisputeReplies.disputeId], references: [paymentDisputes.id] }),
  operator: one(users, { fields: [paymentDisputeReplies.operatorId], references: [users.id] }),
}));

export const paymentRiskHitsRelations = relations(paymentRiskHits, ({ one }) => ({
  rule: one(paymentRiskRules, { fields: [paymentRiskHits.ruleId], references: [paymentRiskRules.id] }),
  user: one(users, { fields: [paymentRiskHits.userId], references: [users.id] }),
}));

export const paymentRiskReviewsRelations = relations(paymentRiskReviews, ({ one }) => ({
  hit: one(paymentRiskHits, { fields: [paymentRiskReviews.hitId], references: [paymentRiskHits.id] }),
  app: one(paymentApps, { fields: [paymentRiskReviews.appId], references: [paymentApps.id] }),
  reviewer: one(users, { fields: [paymentRiskReviews.reviewerId], references: [users.id] }),
}));
