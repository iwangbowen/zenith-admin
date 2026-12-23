import { relations } from 'drizzle-orm';
import { tenants } from '../core';
import {
  mpAccounts,
  mpAutoReplies,
  mpBroadcasts,
  mpConditionalMenus,
  mpDrafts,
  mpFans,
  mpKfAccounts,
  mpKfRoutingConfigs,
  mpKfSessionEvents,
  mpKfSessions,
  mpMaterials,
  mpMenus,
  mpMessages,
  mpMessageTemplates,
  mpQrcodes,
  mpTags,
  mpTemplateSendLogs,
  mpUnmatchedKeywords,
} from '../mp';

export const mpAccountsRelations = relations(mpAccounts, ({ one, many }) => ({
  tenant: one(tenants, { fields: [mpAccounts.tenantId], references: [tenants.id] }),
  tags: many(mpTags),
  fans: many(mpFans),
}));

export const mpTagsRelations = relations(mpTags, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpTags.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpTags.tenantId], references: [tenants.id] }),
}));

export const mpFansRelations = relations(mpFans, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpFans.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpFans.tenantId], references: [tenants.id] }),
}));

export const mpMessagesRelations = relations(mpMessages, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpMessages.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpMessages.tenantId], references: [tenants.id] }),
}));

export const mpAutoRepliesRelations = relations(mpAutoReplies, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpAutoReplies.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpAutoReplies.tenantId], references: [tenants.id] }),
}));

export const mpUnmatchedKeywordsRelations = relations(mpUnmatchedKeywords, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpUnmatchedKeywords.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpUnmatchedKeywords.tenantId], references: [tenants.id] }),
}));

export const mpMenusRelations = relations(mpMenus, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpMenus.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpMenus.tenantId], references: [tenants.id] }),
}));

export const mpConditionalMenusRelations = relations(mpConditionalMenus, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpConditionalMenus.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpConditionalMenus.tenantId], references: [tenants.id] }),
}));

export const mpMaterialsRelations = relations(mpMaterials, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpMaterials.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpMaterials.tenantId], references: [tenants.id] }),
}));

export const mpDraftsRelations = relations(mpDrafts, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpDrafts.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpDrafts.tenantId], references: [tenants.id] }),
}));

export const mpMessageTemplatesRelations = relations(mpMessageTemplates, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpMessageTemplates.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpMessageTemplates.tenantId], references: [tenants.id] }),
}));

export const mpTemplateSendLogsRelations = relations(mpTemplateSendLogs, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpTemplateSendLogs.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpTemplateSendLogs.tenantId], references: [tenants.id] }),
}));

export const mpBroadcastsRelations = relations(mpBroadcasts, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpBroadcasts.accountId], references: [mpAccounts.id] }),
  tag: one(mpTags, { fields: [mpBroadcasts.tagId], references: [mpTags.id] }),
  tenant: one(tenants, { fields: [mpBroadcasts.tenantId], references: [tenants.id] }),
}));

export const mpQrcodesRelations = relations(mpQrcodes, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpQrcodes.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpQrcodes.tenantId], references: [tenants.id] }),
}));

export const mpKfAccountsRelations = relations(mpKfAccounts, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpKfAccounts.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpKfAccounts.tenantId], references: [tenants.id] }),
}));

export const mpKfSessionsRelations = relations(mpKfSessions, ({ one, many }) => ({
  account: one(mpAccounts, { fields: [mpKfSessions.accountId], references: [mpAccounts.id] }),
  kf: one(mpKfAccounts, { fields: [mpKfSessions.kfId], references: [mpKfAccounts.id] }),
  events: many(mpKfSessionEvents),
  tenant: one(tenants, { fields: [mpKfSessions.tenantId], references: [tenants.id] }),
}));

export const mpKfSessionEventsRelations = relations(mpKfSessionEvents, ({ one }) => ({
  session: one(mpKfSessions, { fields: [mpKfSessionEvents.sessionId], references: [mpKfSessions.id] }),
  fromKf: one(mpKfAccounts, { fields: [mpKfSessionEvents.fromKfId], references: [mpKfAccounts.id] }),
  toKf: one(mpKfAccounts, { fields: [mpKfSessionEvents.toKfId], references: [mpKfAccounts.id] }),
}));

export const mpKfRoutingConfigsRelations = relations(mpKfRoutingConfigs, ({ one }) => ({
  account: one(mpAccounts, { fields: [mpKfRoutingConfigs.accountId], references: [mpAccounts.id] }),
  tenant: one(tenants, { fields: [mpKfRoutingConfigs.tenantId], references: [tenants.id] }),
}));
