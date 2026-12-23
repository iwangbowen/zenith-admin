import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { managedFiles } from '../files';
import {
  loginRiskEvents,
  passwordResetTokens,
  userApiTokens,
  userSignatures,
  userMfaFactors,
  userOauthAccounts,
  userTrustedDevices,
} from '../auth';

export const userOauthAccountsRelations = relations(userOauthAccounts, ({ one }) => ({
  user: one(users, { fields: [userOauthAccounts.userId], references: [users.id] }),
}));

export const userApiTokensRelations = relations(userApiTokens, ({ one }) => ({
  user: one(users, { fields: [userApiTokens.userId], references: [users.id] }),
}));

export const passwordResetTokensRelations = relations(passwordResetTokens, ({ one }) => ({
  user: one(users, { fields: [passwordResetTokens.userId], references: [users.id] }),
}));

export const userMfaFactorsRelations = relations(userMfaFactors, ({ one }) => ({
  user: one(users, { fields: [userMfaFactors.userId], references: [users.id] }),
}));

export const userTrustedDevicesRelations = relations(userTrustedDevices, ({ one }) => ({
  user: one(users, { fields: [userTrustedDevices.userId], references: [users.id] }),
}));

export const loginRiskEventsRelations = relations(loginRiskEvents, ({ one }) => ({
  user: one(users, { fields: [loginRiskEvents.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [loginRiskEvents.tenantId], references: [tenants.id] }),
}));

export const userSignaturesRelations = relations(userSignatures, ({ one }) => ({
  user: one(users, { fields: [userSignatures.userId], references: [users.id] }),
  file: one(managedFiles, { fields: [userSignatures.fileId], references: [managedFiles.id] }),
}));
