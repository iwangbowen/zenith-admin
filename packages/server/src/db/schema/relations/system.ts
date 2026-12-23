import { relations } from 'drizzle-orm';
import { users } from '../core';
import { cronJobLogs, cronJobs, userFeedbacks, systemSettings, systemSettingsRevisions } from '../system';

export const cronJobsRelations = relations(cronJobs, ({ many }) => ({
  logs: many(cronJobLogs),
}));

export const cronJobLogsRelations = relations(cronJobLogs, ({ one }) => ({
  job: one(cronJobs, { fields: [cronJobLogs.jobId], references: [cronJobs.id] }),
}));

export const userFeedbacksRelations = relations(userFeedbacks, ({ one }) => ({
  user: one(users, { fields: [userFeedbacks.userId], references: [users.id], relationName: 'feedbackSubmitter' }),
  handler: one(users, { fields: [userFeedbacks.handledBy], references: [users.id], relationName: 'feedbackHandler' }),
}));

export const systemSettingsRelations = relations(systemSettings, ({ one, many }) => ({
  currentRevision: one(systemSettingsRevisions, {
    fields: [systemSettings.currentRevisionId],
    references: [systemSettingsRevisions.id],
    relationName: 'settingsCurrentRevision',
  }),
  revisions: many(systemSettingsRevisions, { relationName: 'settingsRevisionOwner' }),
}));

export const systemSettingsRevisionsRelations = relations(systemSettingsRevisions, ({ one }) => ({
  settings: one(systemSettings, {
    fields: [systemSettingsRevisions.settingsId],
    references: [systemSettings.id],
    relationName: 'settingsRevisionOwner',
  }),
}));
