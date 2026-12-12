import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { managedFiles } from '../files';
import { asyncTaskItems, asyncTaskSubjects, asyncTasks, exportJobDownloads, exportJobs } from '../tasks';
import { reportDeliveryRuns } from '../report';
import { reportDqRuns } from '../report-platform';
import { cmsPublishArtifacts } from '../cms';

export const exportJobsRelations = relations(exportJobs, ({ one, many }) => ({
  task: one(asyncTasks, { fields: [exportJobs.taskId], references: [asyncTasks.id] }),
  file: one(managedFiles, { fields: [exportJobs.fileId], references: [managedFiles.id] }),
  tenant: one(tenants, { fields: [exportJobs.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [exportJobs.createdBy], references: [users.id] }),
  downloads: many(exportJobDownloads),
}));

export const exportJobDownloadsRelations = relations(exportJobDownloads, ({ one }) => ({
  job: one(exportJobs, { fields: [exportJobDownloads.jobId], references: [exportJobs.id] }),
  user: one(users, { fields: [exportJobDownloads.downloadedBy], references: [users.id] }),
  tenant: one(tenants, { fields: [exportJobDownloads.tenantId], references: [tenants.id] }),
}));

export const asyncTasksRelations = relations(asyncTasks, ({ one, many }) => ({
  tenant: one(tenants, { fields: [asyncTasks.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [asyncTasks.createdBy], references: [users.id] }),
  items: many(asyncTaskItems),
  subjects: many(asyncTaskSubjects),
  cmsPublishArtifacts: many(cmsPublishArtifacts),
  reportDeliveryRuns: many(reportDeliveryRuns),
  reportDqRuns: many(reportDqRuns),
}));

export const asyncTaskItemsRelations = relations(asyncTaskItems, ({ one }) => ({
  task: one(asyncTasks, { fields: [asyncTaskItems.taskId], references: [asyncTasks.id] }),
}));

export const asyncTaskSubjectsRelations = relations(asyncTaskSubjects, ({ one }) => ({
  task: one(asyncTasks, { fields: [asyncTaskSubjects.taskId], references: [asyncTasks.id] }),
}));
