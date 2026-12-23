import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import {
  aiConversations,
  aiMessages,
  aiPromptTemplates,
  aiProviderConfigs,
  userAiConfigs,
  aiKnowledgeBases,
  aiKbDocuments,
  aiKbChunks,
} from '../ai';

export const aiProviderConfigsRelations = relations(aiProviderConfigs, ({ one }) => ({
  createdByUser: one(users, { fields: [aiProviderConfigs.createdBy], references: [users.id] }),
}));

export const aiConversationsRelations = relations(aiConversations, ({ one, many }) => ({
  user: one(users, { fields: [aiConversations.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [aiConversations.tenantId], references: [tenants.id] }),
  messages: many(aiMessages),
}));

export const aiMessagesRelations = relations(aiMessages, ({ one }) => ({
  conversation: one(aiConversations, { fields: [aiMessages.conversationId], references: [aiConversations.id] }),
}));

export const userAiConfigsRelations = relations(userAiConfigs, ({ one }) => ({
  user: one(users, { fields: [userAiConfigs.userId], references: [users.id] }),
}));

export const aiPromptTemplatesRelations = relations(aiPromptTemplates, ({ one }) => ({
  user: one(users, { fields: [aiPromptTemplates.userId], references: [users.id] }),
  createdByUser: one(users, { fields: [aiPromptTemplates.createdBy], references: [users.id] }),
}));

export const aiKnowledgeBasesRelations = relations(aiKnowledgeBases, ({ one, many }) => ({
  user: one(users, { fields: [aiKnowledgeBases.userId], references: [users.id] }),
  documents: many(aiKbDocuments),
}));

export const aiKbDocumentsRelations = relations(aiKbDocuments, ({ one, many }) => ({
  knowledgeBase: one(aiKnowledgeBases, { fields: [aiKbDocuments.kbId], references: [aiKnowledgeBases.id] }),
  chunks: many(aiKbChunks),
}));

export const aiKbChunksRelations = relations(aiKbChunks, ({ one }) => ({
  knowledgeBase: one(aiKnowledgeBases, { fields: [aiKbChunks.kbId], references: [aiKnowledgeBases.id] }),
  document: one(aiKbDocuments, { fields: [aiKbChunks.docId], references: [aiKbDocuments.id] }),
}));
