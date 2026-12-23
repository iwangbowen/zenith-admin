import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import {
  broadcastCampaigns,
  emailSendLogs,
  emailTemplates,
  inAppMessages,
  inAppTemplates,
  notificationOutbox,
  notificationOutboxSubjects,
  pushConfigs,
  pushSendLogs,
  smsConfigs,
  smsSendLogs,
  smsTemplates,
} from '../messaging';
import { clientApps } from '../app-releases';

export const notificationOutboxRelations = relations(notificationOutbox, ({ many }) => ({
  subjects: many(notificationOutboxSubjects),
}));

export const notificationOutboxSubjectsRelations = relations(notificationOutboxSubjects, ({ one }) => ({
  outbox: one(notificationOutbox, {
    fields: [notificationOutboxSubjects.outboxId],
    references: [notificationOutbox.id],
  }),
}));

export const emailTemplatesRelations = relations(emailTemplates, ({ one, many }) => ({
  tenant: one(tenants, { fields: [emailTemplates.tenantId], references: [tenants.id] }),
  logs: many(emailSendLogs),
}));

export const emailSendLogsRelations = relations(emailSendLogs, ({ one }) => ({
  template: one(emailTemplates, { fields: [emailSendLogs.templateId], references: [emailTemplates.id] }),
  user: one(users, { fields: [emailSendLogs.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [emailSendLogs.tenantId], references: [tenants.id] }),
}));

export const smsConfigsRelations = relations(smsConfigs, ({ one, many }) => ({
  tenant: one(tenants, { fields: [smsConfigs.tenantId], references: [tenants.id] }),
  logs: many(smsSendLogs),
}));

export const smsTemplatesRelations = relations(smsTemplates, ({ one, many }) => ({
  tenant: one(tenants, { fields: [smsTemplates.tenantId], references: [tenants.id] }),
  logs: many(smsSendLogs),
}));

export const smsSendLogsRelations = relations(smsSendLogs, ({ one }) => ({
  config: one(smsConfigs, { fields: [smsSendLogs.configId], references: [smsConfigs.id] }),
  template: one(smsTemplates, { fields: [smsSendLogs.templateId], references: [smsTemplates.id] }),
  user: one(users, { fields: [smsSendLogs.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [smsSendLogs.tenantId], references: [tenants.id] }),
}));

export const inAppTemplatesRelations = relations(inAppTemplates, ({ one, many }) => ({
  tenant: one(tenants, { fields: [inAppTemplates.tenantId], references: [tenants.id] }),
  messages: many(inAppMessages),
}));

export const inAppMessagesRelations = relations(inAppMessages, ({ one }) => ({
  template: one(inAppTemplates, { fields: [inAppMessages.templateId], references: [inAppTemplates.id] }),
  user: one(users, { fields: [inAppMessages.userId], references: [users.id], relationName: 'inAppMessageUser' }),
  sender: one(users, { fields: [inAppMessages.senderId], references: [users.id], relationName: 'inAppMessageSender' }),
  tenant: one(tenants, { fields: [inAppMessages.tenantId], references: [tenants.id] }),
}));

export const pushConfigsRelations = relations(pushConfigs, ({ one }) => ({
  app: one(clientApps, { fields: [pushConfigs.appId], references: [clientApps.id] }),
}));

export const pushSendLogsRelations = relations(pushSendLogs, ({ one }) => ({
  config: one(pushConfigs, { fields: [pushSendLogs.configId], references: [pushConfigs.id] }),
  app: one(clientApps, { fields: [pushSendLogs.appId], references: [clientApps.id] }),
}));

export const broadcastCampaignsRelations = relations(broadcastCampaigns, ({ one }) => ({
  creator: one(users, { fields: [broadcastCampaigns.createdBy], references: [users.id] }),
}));
