import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { paymentApps } from '../payment';
import {
  appWebhookDeliveries,
  appWebhookSubscriptions,
  oauth2AuthorizationCodes,
  oauth2Clients,
  oauth2TokenFamilies,
  oauth2Tokens,
  oauth2UserGrants,
  ratePlans,
} from '../open-platform';

export const oauth2ClientsRelations = relations(oauth2Clients, ({ one, many }) => ({
  tenant: one(tenants, { fields: [oauth2Clients.tenantId], references: [tenants.id] }),
  paymentApp: one(paymentApps, {
    fields: [oauth2Clients.id],
    references: [paymentApps.openClientId],
    relationName: 'paymentAppOpenClient',
  }),
  owner: one(users, { fields: [oauth2Clients.ownerId], references: [users.id], relationName: 'oauth2ClientOwner' }),
  reviewer: one(users, {
    fields: [oauth2Clients.reviewedBy],
    references: [users.id],
    relationName: 'oauth2ClientReviewer',
  }),
  ratePlan: one(ratePlans, { fields: [oauth2Clients.ratePlanId], references: [ratePlans.id] }),
  webhookSubscriptions: many(appWebhookSubscriptions),
}));

export const oauth2AuthorizationCodesRelations = relations(oauth2AuthorizationCodes, ({ one }) => ({
  user: one(users, { fields: [oauth2AuthorizationCodes.userId], references: [users.id] }),
}));

export const oauth2TokensRelations = relations(oauth2Tokens, ({ one }) => ({
  user: one(users, { fields: [oauth2Tokens.userId], references: [users.id] }),
  family: one(oauth2TokenFamilies, { fields: [oauth2Tokens.familyId], references: [oauth2TokenFamilies.id] }),
}));

export const oauth2TokenFamiliesRelations = relations(oauth2TokenFamilies, ({ one, many }) => ({
  user: one(users, { fields: [oauth2TokenFamilies.userId], references: [users.id] }),
  tokens: many(oauth2Tokens),
}));

export const oauth2UserGrantsRelations = relations(oauth2UserGrants, ({ one }) => ({
  user: one(users, { fields: [oauth2UserGrants.userId], references: [users.id] }),
}));

export const ratePlansRelations = relations(ratePlans, ({ many }) => ({
  clients: many(oauth2Clients),
}));

export const appWebhookSubscriptionsRelations = relations(appWebhookSubscriptions, ({ one, many }) => ({
  client: one(oauth2Clients, { fields: [appWebhookSubscriptions.clientId], references: [oauth2Clients.clientId] }),
  tenant: one(tenants, { fields: [appWebhookSubscriptions.tenantId], references: [tenants.id] }),
  deliveries: many(appWebhookDeliveries),
}));

export const appWebhookDeliveriesRelations = relations(appWebhookDeliveries, ({ one }) => ({
  subscription: one(appWebhookSubscriptions, {
    fields: [appWebhookDeliveries.subscriptionId],
    references: [appWebhookSubscriptions.id],
  }),
  tenant: one(tenants, { fields: [appWebhookDeliveries.tenantId], references: [tenants.id] }),
}));
