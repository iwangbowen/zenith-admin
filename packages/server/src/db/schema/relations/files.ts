import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import { businessFiles, fileStorageConfigs, managedFiles, uploadChunks, uploadSessions } from '../files';

export const fileStorageConfigsRelations = relations(fileStorageConfigs, ({ many }) => ({
  files: many(managedFiles),
}));

export const managedFilesRelations = relations(managedFiles, ({ one }) => ({
  storageConfig: one(fileStorageConfigs, {
    fields: [managedFiles.storageConfigId],
    references: [fileStorageConfigs.id],
  }),
  tenant: one(tenants, { fields: [managedFiles.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [managedFiles.createdBy], references: [users.id] }),
}));

export const uploadSessionsRelations = relations(uploadSessions, ({ one, many }) => ({
  storageConfig: one(fileStorageConfigs, {
    fields: [uploadSessions.storageConfigId],
    references: [fileStorageConfigs.id],
  }),
  tenant: one(tenants, { fields: [uploadSessions.tenantId], references: [tenants.id] }),
  createdByUser: one(users, { fields: [uploadSessions.createdBy], references: [users.id] }),
  chunks: many(uploadChunks),
}));

export const uploadChunksRelations = relations(uploadChunks, ({ one }) => ({
  session: one(uploadSessions, { fields: [uploadChunks.uploadSessionId], references: [uploadSessions.id] }),
}));

export const businessFilesRelations = relations(businessFiles, ({ one }) => ({
  file: one(managedFiles, { fields: [businessFiles.fileId], references: [managedFiles.id] }),
  tenant: one(tenants, { fields: [businessFiles.tenantId], references: [tenants.id] }),
}));
