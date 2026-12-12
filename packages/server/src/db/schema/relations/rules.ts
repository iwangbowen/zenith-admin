import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { workflowCategories } from '../workflow';
import { ruleDecisionTables, ruleDecisionTableVersions, ruleTestCases } from '../rules';

export const ruleDecisionTablesRelations = relations(ruleDecisionTables, ({ one, many }) => ({
  tenant: one(tenants, { fields: [ruleDecisionTables.tenantId], references: [tenants.id] }),
  category: one(workflowCategories, { fields: [ruleDecisionTables.categoryId], references: [workflowCategories.id] }),
  createdByUser: one(users, { fields: [ruleDecisionTables.createdBy], references: [users.id] }),
  versions: many(ruleDecisionTableVersions),
  cases: many(ruleTestCases),
}));

export const ruleDecisionTableVersionsRelations = relations(ruleDecisionTableVersions, ({ one }) => ({
  table: one(ruleDecisionTables, { fields: [ruleDecisionTableVersions.tableId], references: [ruleDecisionTables.id] }),
  publishedByUser: one(users, { fields: [ruleDecisionTableVersions.publishedBy], references: [users.id] }),
  tenant: one(tenants, { fields: [ruleDecisionTableVersions.tenantId], references: [tenants.id] }),
}));

export const ruleTestCasesRelations = relations(ruleTestCases, ({ one }) => ({
  table: one(ruleDecisionTables, { fields: [ruleTestCases.tableId], references: [ruleDecisionTables.id] }),
  tenant: one(tenants, { fields: [ruleTestCases.tenantId], references: [tenants.id] }),
}));
