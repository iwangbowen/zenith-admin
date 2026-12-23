import { relations } from 'drizzle-orm';
import {
  numberingRules,
  numberingVersions,
  numberingBindings,
  numberingCounters,
  numberingAllocations,
} from '../numbering';
import { tenants, users } from '../core';

export const numberingRulesRelations = relations(numberingRules, ({ one, many }) => ({
  tenant: one(tenants, { fields: [numberingRules.tenantId], references: [tenants.id] }),
  createdByUser: one(users, {
    fields: [numberingRules.createdBy],
    references: [users.id],
    relationName: 'numberingRuleCreator',
  }),
  updatedByUser: one(users, {
    fields: [numberingRules.updatedBy],
    references: [users.id],
    relationName: 'numberingRuleUpdater',
  }),
  versions: many(numberingVersions),
  bindings: many(numberingBindings),
  counters: many(numberingCounters),
  allocations: many(numberingAllocations),
}));

export const numberingVersionsRelations = relations(numberingVersions, ({ one }) => ({
  rule: one(numberingRules, { fields: [numberingVersions.ruleId], references: [numberingRules.id] }),
}));

export const numberingBindingsRelations = relations(numberingBindings, ({ one }) => ({
  rule: one(numberingRules, { fields: [numberingBindings.ruleId], references: [numberingRules.id] }),
  version: one(numberingVersions, { fields: [numberingBindings.versionId], references: [numberingVersions.id] }),
  tenant: one(tenants, { fields: [numberingBindings.tenantId], references: [tenants.id] }),
}));

export const numberingCountersRelations = relations(numberingCounters, ({ one }) => ({
  rule: one(numberingRules, { fields: [numberingCounters.ruleId], references: [numberingRules.id] }),
}));

export const numberingAllocationsRelations = relations(numberingAllocations, ({ one }) => ({
  rule: one(numberingRules, { fields: [numberingAllocations.ruleId], references: [numberingRules.id] }),
  version: one(numberingVersions, { fields: [numberingAllocations.versionId], references: [numberingVersions.id] }),
}));
