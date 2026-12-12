import { relations } from 'drizzle-orm';
import { users } from '../core';
import { managedFiles } from '../files';
import { dbBackups } from '../db-admin';

export const dbBackupsRelations = relations(dbBackups, ({ one }) => ({
  file: one(managedFiles, { fields: [dbBackups.fileId], references: [managedFiles.id] }),
  createdByUser: one(users, { fields: [dbBackups.createdBy], references: [users.id] }),
}));
