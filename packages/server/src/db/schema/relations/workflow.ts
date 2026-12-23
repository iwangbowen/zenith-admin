import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { managedFiles } from '../files';
import {
  workflowNodeActivations,
  workflowApprovalSlots,
  workflowSignGroups,
  workflowAttachmentLinks,
  workflowAttachmentUploads,
  workflowAutomations,
  workflowCategories,
  workflowComments,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowDelegations,
  workflowForms,
  workflowInstances,
  workflowJobExecutions,
  workflowJobs,
  workflowQuickPhrases,
  workflowTaskConsults,
  workflowTasks,
  workflowTaskTransfers,
  workflowTaskUrges,
  workflowTokens,
} from '../workflow';
import { reportPrintTemplates } from '../report';

export const workflowCategoriesRelations = relations(workflowCategories, ({ one, many }) => ({
  tenant: one(tenants, { fields: [workflowCategories.tenantId], references: [tenants.id] }),
  definitions: many(workflowDefinitions),
  forms: many(workflowForms),
}));

export const workflowFormsRelations = relations(workflowForms, ({ one, many }) => ({
  tenant: one(tenants, { fields: [workflowForms.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [workflowForms.createdBy], references: [users.id] }),
  category: one(workflowCategories, { fields: [workflowForms.categoryId], references: [workflowCategories.id] }),
  definitions: many(workflowDefinitions),
}));

export const workflowDefinitionsRelations = relations(workflowDefinitions, ({ one, many }) => ({
  tenant: one(tenants, { fields: [workflowDefinitions.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [workflowDefinitions.createdBy], references: [users.id] }),
  category: one(workflowCategories, { fields: [workflowDefinitions.categoryId], references: [workflowCategories.id] }),
  form: one(workflowForms, { fields: [workflowDefinitions.formId], references: [workflowForms.id] }),
  printTemplate: one(reportPrintTemplates, {
    fields: [workflowDefinitions.printTemplateId],
    references: [reportPrintTemplates.id],
  }),
  instances: many(workflowInstances),
  versions: many(workflowDefinitionVersions),
  automations: many(workflowAutomations),
}));

export const workflowAutomationsRelations = relations(workflowAutomations, ({ one }) => ({
  definition: one(workflowDefinitions, {
    fields: [workflowAutomations.definitionId],
    references: [workflowDefinitions.id],
  }),
  tenant: one(tenants, { fields: [workflowAutomations.tenantId], references: [tenants.id] }),
}));

export const workflowDefinitionVersionsRelations = relations(workflowDefinitionVersions, ({ one }) => ({
  definition: one(workflowDefinitions, {
    fields: [workflowDefinitionVersions.definitionId],
    references: [workflowDefinitions.id],
  }),
  publishedByUser: one(users, { fields: [workflowDefinitionVersions.publishedBy], references: [users.id] }),
  tenant: one(tenants, { fields: [workflowDefinitionVersions.tenantId], references: [tenants.id] }),
}));

export const workflowCommentsRelations = relations(workflowComments, ({ one }) => ({
  instance: one(workflowInstances, { fields: [workflowComments.instanceId], references: [workflowInstances.id] }),
  task: one(workflowTasks, { fields: [workflowComments.taskId], references: [workflowTasks.id] }),
  user: one(users, { fields: [workflowComments.userId], references: [users.id] }),
}));

export const workflowQuickPhrasesRelations = relations(workflowQuickPhrases, ({ one }) => ({
  user: one(users, { fields: [workflowQuickPhrases.userId], references: [users.id] }),
}));

export const workflowDelegationsRelations = relations(workflowDelegations, ({ one }) => ({
  principal: one(users, {
    fields: [workflowDelegations.principalId],
    references: [users.id],
    relationName: 'delegationPrincipal',
  }),
  delegate: one(users, {
    fields: [workflowDelegations.delegateId],
    references: [users.id],
    relationName: 'delegationDelegate',
  }),
  definition: one(workflowDefinitions, {
    fields: [workflowDelegations.definitionId],
    references: [workflowDefinitions.id],
  }),
  tenant: one(tenants, { fields: [workflowDelegations.tenantId], references: [tenants.id] }),
}));

export const workflowTaskConsultsRelations = relations(workflowTaskConsults, ({ one }) => ({
  task: one(workflowTasks, { fields: [workflowTaskConsults.taskId], references: [workflowTasks.id] }),
  instance: one(workflowInstances, { fields: [workflowTaskConsults.instanceId], references: [workflowInstances.id] }),
  inviter: one(users, {
    fields: [workflowTaskConsults.inviterId],
    references: [users.id],
    relationName: 'consultInviter',
  }),
  consultee: one(users, {
    fields: [workflowTaskConsults.consulteeId],
    references: [users.id],
    relationName: 'consultConsultee',
  }),
}));

export const workflowInstancesRelations = relations(workflowInstances, ({ one, many }) => ({
  definition: one(workflowDefinitions, {
    fields: [workflowInstances.definitionId],
    references: [workflowDefinitions.id],
  }),
  initiator: one(users, { fields: [workflowInstances.initiatorId], references: [users.id] }),
  tenant: one(tenants, { fields: [workflowInstances.tenantId], references: [tenants.id] }),
  tasks: many(workflowTasks),
  tokens: many(workflowTokens),
  approvalActivations: many(workflowNodeActivations),
  comments: many(workflowComments),
  consults: many(workflowTaskConsults),
  transfers: many(workflowTaskTransfers),
  parentInstance: one(workflowInstances, {
    fields: [workflowInstances.parentInstanceId],
    references: [workflowInstances.id],
    relationName: 'workflowInstanceChildren',
  }),
  childInstances: many(workflowInstances, { relationName: 'workflowInstanceChildren' }),
}));

export const workflowTaskTransfersRelations = relations(workflowTaskTransfers, ({ one }) => ({
  instance: one(workflowInstances, { fields: [workflowTaskTransfers.instanceId], references: [workflowInstances.id] }),
}));

export const workflowTasksRelations = relations(workflowTasks, ({ one, many }) => ({
  activation: one(workflowNodeActivations, {
    fields: [workflowTasks.activationId],
    references: [workflowNodeActivations.id],
  }),
  slot: one(workflowApprovalSlots, {
    fields: [workflowTasks.slotId],
    references: [workflowApprovalSlots.id],
    relationName: 'taskSlot',
  }),
  instance: one(workflowInstances, { fields: [workflowTasks.instanceId], references: [workflowInstances.id] }),
  assignee: one(users, { fields: [workflowTasks.assigneeId], references: [users.id] }),
  urges: many(workflowTaskUrges),
}));

export const workflowTokensRelations = relations(workflowTokens, ({ one }) => ({
  instance: one(workflowInstances, { fields: [workflowTokens.instanceId], references: [workflowInstances.id] }),
  tenant: one(tenants, { fields: [workflowTokens.tenantId], references: [tenants.id] }),
}));

export const workflowTaskUrgesRelations = relations(workflowTaskUrges, ({ one }) => ({
  task: one(workflowTasks, { fields: [workflowTaskUrges.taskId], references: [workflowTasks.id] }),
  instance: one(workflowInstances, { fields: [workflowTaskUrges.instanceId], references: [workflowInstances.id] }),
  urger: one(users, { fields: [workflowTaskUrges.urgerId], references: [users.id] }),
}));

export const workflowJobsRelations = relations(workflowJobs, ({ one, many }) => ({
  instance: one(workflowInstances, { fields: [workflowJobs.instanceId], references: [workflowInstances.id] }),
  task: one(workflowTasks, { fields: [workflowJobs.taskId], references: [workflowTasks.id] }),
  tenant: one(tenants, { fields: [workflowJobs.tenantId], references: [tenants.id] }),
  executions: many(workflowJobExecutions),
}));

export const workflowJobExecutionsRelations = relations(workflowJobExecutions, ({ one }) => ({
  job: one(workflowJobs, { fields: [workflowJobExecutions.jobId], references: [workflowJobs.id] }),
}));

export const workflowAttachmentUploadsRelations = relations(workflowAttachmentUploads, ({ one }) => ({
  file: one(managedFiles, { fields: [workflowAttachmentUploads.fileId], references: [managedFiles.id] }),
  uploader: one(users, { fields: [workflowAttachmentUploads.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [workflowAttachmentUploads.tenantId], references: [tenants.id] }),
}));

export const workflowAttachmentLinksRelations = relations(workflowAttachmentLinks, ({ one }) => ({
  file: one(managedFiles, { fields: [workflowAttachmentLinks.fileId], references: [managedFiles.id] }),
  instance: one(workflowInstances, {
    fields: [workflowAttachmentLinks.instanceId],
    references: [workflowInstances.id],
  }),
  task: one(workflowTasks, {
    fields: [workflowAttachmentLinks.taskId, workflowAttachmentLinks.instanceId],
    references: [workflowTasks.id, workflowTasks.instanceId],
  }),
  comment: one(workflowComments, {
    fields: [workflowAttachmentLinks.commentId, workflowAttachmentLinks.instanceId],
    references: [workflowComments.id, workflowComments.instanceId],
  }),
  tenant: one(tenants, { fields: [workflowAttachmentLinks.tenantId], references: [tenants.id] }),
}));

export const workflowNodeActivationsRelations = relations(workflowNodeActivations, ({ one, many }) => ({
  instance: one(workflowInstances, {
    fields: [workflowNodeActivations.instanceId],
    references: [workflowInstances.id],
  }),
  token: one(workflowTokens, { fields: [workflowNodeActivations.tokenId], references: [workflowTokens.id] }),
  slots: many(workflowApprovalSlots),
  signGroups: many(workflowSignGroups),
  tasks: many(workflowTasks),
}));

export const workflowApprovalSlotsRelations = relations(workflowApprovalSlots, ({ one, many }) => ({
  activation: one(workflowNodeActivations, {
    fields: [workflowApprovalSlots.activationId],
    references: [workflowNodeActivations.id],
  }),
  currentAssignee: one(users, { fields: [workflowApprovalSlots.currentAssigneeId], references: [users.id] }),
  group: one(workflowSignGroups, {
    fields: [workflowApprovalSlots.groupId],
    references: [workflowSignGroups.id],
    relationName: 'groupMembers',
  }),
  anchoredGroups: many(workflowSignGroups, { relationName: 'groupAnchor' }),
  tasks: many(workflowTasks, { relationName: 'taskSlot' }),
}));

export const workflowSignGroupsRelations = relations(workflowSignGroups, ({ one, many }) => ({
  activation: one(workflowNodeActivations, {
    fields: [workflowSignGroups.activationId],
    references: [workflowNodeActivations.id],
  }),
  anchorSlot: one(workflowApprovalSlots, {
    fields: [workflowSignGroups.anchorSlotId],
    references: [workflowApprovalSlots.id],
    relationName: 'groupAnchor',
  }),
  slots: many(workflowApprovalSlots, { relationName: 'groupMembers' }),
}));
