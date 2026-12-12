import { relations } from 'drizzle-orm';
import { operationLogSubjects, operationLogs } from '../logs';

export const operationLogsRelations = relations(operationLogs, ({ many }) => ({
  subjects: many(operationLogSubjects),
}));

export const operationLogSubjectsRelations = relations(operationLogSubjects, ({ one }) => ({
  operationLog: one(operationLogs, { fields: [operationLogSubjects.operationLogId], references: [operationLogs.id] }),
}));
