import { relations } from 'drizzle-orm';
import { roles, tenants, users } from '../core';
import {
  identityRoleVersions,
  identityUserPermissions,
  identityAccessGrantItems,
  identityAccessGrants,
  identityAccessRequestItems,
  identityAccessRequests,
  identityAccessReviewCampaigns,
  identityAccessReviewItems,
  identityPermissionPolicies,
} from '../identity-access';
import { workflowInstances } from '../workflow';

export const identityPermissionPoliciesRelations = relations(identityPermissionPolicies, ({ one }) => ({
  tenant: one(tenants, { fields: [identityPermissionPolicies.tenantId], references: [tenants.id] }),
}));

export const identityAccessRequestsRelations = relations(identityAccessRequests, ({ one, many }) => ({
  tenant: one(tenants, { fields: [identityAccessRequests.tenantId], references: [tenants.id] }),
  applicant: one(users, {
    fields: [identityAccessRequests.applicantUserId],
    references: [users.id],
    relationName: 'accessRequestApplicant',
  }),
  target: one(users, {
    fields: [identityAccessRequests.targetUserId],
    references: [users.id],
    relationName: 'accessRequestTarget',
  }),
  workflowInstance: one(workflowInstances, {
    fields: [identityAccessRequests.workflowInstanceId],
    references: [workflowInstances.id],
  }),
  items: many(identityAccessRequestItems),
  grants: many(identityAccessGrants),
}));

export const identityAccessRequestItemsRelations = relations(identityAccessRequestItems, ({ one }) => ({
  request: one(identityAccessRequests, {
    fields: [identityAccessRequestItems.requestId],
    references: [identityAccessRequests.id],
  }),
  role: one(roles, { fields: [identityAccessRequestItems.roleId], references: [roles.id] }),
}));

export const identityAccessGrantsRelations = relations(identityAccessGrants, ({ one, many }) => ({
  tenant: one(tenants, { fields: [identityAccessGrants.tenantId], references: [tenants.id] }),
  user: one(users, { fields: [identityAccessGrants.userId], references: [users.id], relationName: 'accessGrantUser' }),
  request: one(identityAccessRequests, {
    fields: [identityAccessGrants.requestId],
    references: [identityAccessRequests.id],
  }),
  approver: one(users, {
    fields: [identityAccessGrants.approvedBy],
    references: [users.id],
    relationName: 'accessGrantApprover',
  }),
  revoker: one(users, {
    fields: [identityAccessGrants.revokedBy],
    references: [users.id],
    relationName: 'accessGrantRevoker',
  }),
  items: many(identityAccessGrantItems),
}));

export const identityAccessGrantItemsRelations = relations(identityAccessGrantItems, ({ one }) => ({
  grant: one(identityAccessGrants, {
    fields: [identityAccessGrantItems.grantId],
    references: [identityAccessGrants.id],
  }),
}));

export const identityAccessReviewCampaignsRelations = relations(identityAccessReviewCampaigns, ({ one, many }) => ({
  tenant: one(tenants, { fields: [identityAccessReviewCampaigns.tenantId], references: [tenants.id] }),
  reviewer: one(users, { fields: [identityAccessReviewCampaigns.reviewerId], references: [users.id] }),
  items: many(identityAccessReviewItems),
}));

export const identityAccessReviewItemsRelations = relations(identityAccessReviewItems, ({ one }) => ({
  campaign: one(identityAccessReviewCampaigns, {
    fields: [identityAccessReviewItems.campaignId],
    references: [identityAccessReviewCampaigns.id],
  }),
  tenant: one(tenants, { fields: [identityAccessReviewItems.tenantId], references: [tenants.id] }),
  user: one(users, {
    fields: [identityAccessReviewItems.userId],
    references: [users.id],
    relationName: 'accessReviewUser',
  }),
  decider: one(users, {
    fields: [identityAccessReviewItems.decidedBy],
    references: [users.id],
    relationName: 'accessReviewDecider',
  }),
  reviewer: one(users, {
    fields: [identityAccessReviewItems.reviewerId],
    references: [users.id],
    relationName: 'accessReviewItemReviewer',
  }),
}));

export const identityUserPermissionsRelations = relations(identityUserPermissions, ({ one }) => ({
  user: one(users, { fields: [identityUserPermissions.userId], references: [users.id] }),
}));

export const identityRoleVersionsRelations = relations(identityRoleVersions, ({ one }) => ({
  role: one(roles, { fields: [identityRoleVersions.roleId], references: [roles.id] }),
}));
