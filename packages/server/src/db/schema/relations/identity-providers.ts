import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { identityProviderSyncLogs, tenantIdentityProviders, userIdentityAccounts } from '../identity-providers';

export const tenantIdentityProvidersRelations = relations(tenantIdentityProviders, ({ one, many }) => ({
  tenant: one(tenants, { fields: [tenantIdentityProviders.tenantId], references: [tenants.id] }),
  accounts: many(userIdentityAccounts),
  syncLogs: many(identityProviderSyncLogs),
}));

export const userIdentityAccountsRelations = relations(userIdentityAccounts, ({ one }) => ({
  user: one(users, { fields: [userIdentityAccounts.userId], references: [users.id] }),
  provider: one(tenantIdentityProviders, {
    fields: [userIdentityAccounts.providerId],
    references: [tenantIdentityProviders.id],
  }),
}));

export const identityProviderSyncLogsRelations = relations(identityProviderSyncLogs, ({ one }) => ({
  provider: one(tenantIdentityProviders, {
    fields: [identityProviderSyncLogs.providerId],
    references: [tenantIdentityProviders.id],
  }),
}));
