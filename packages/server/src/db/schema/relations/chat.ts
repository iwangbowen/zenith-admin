import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import {
  chatConversationMembers,
  chatConversations,
  chatMessageReactions,
  chatMessages,
  chatWebhooks,
  chatQuickReplies,
  chatScheduledMessages,
  chatCustomEmojis,
  chatGroupInvites,
  chatGroupJoinRequests,
} from '../chat';

export const chatConversationsRelations = relations(chatConversations, ({ one, many }) => ({
  createdByUser: one(users, { fields: [chatConversations.createdBy], references: [users.id] }),
  tenant: one(tenants, { fields: [chatConversations.tenantId], references: [tenants.id] }),
  members: many(chatConversationMembers),
  messages: many(chatMessages),
}));

export const chatConversationMembersRelations = relations(chatConversationMembers, ({ one }) => ({
  conversation: one(chatConversations, {
    fields: [chatConversationMembers.conversationId],
    references: [chatConversations.id],
  }),
  user: one(users, { fields: [chatConversationMembers.userId], references: [users.id] }),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one, many }) => ({
  conversation: one(chatConversations, { fields: [chatMessages.conversationId], references: [chatConversations.id] }),
  sender: one(users, { fields: [chatMessages.senderId], references: [users.id] }),
  reactions: many(chatMessageReactions),
}));

export const chatMessageReactionsRelations = relations(chatMessageReactions, ({ one }) => ({
  message: one(chatMessages, { fields: [chatMessageReactions.messageId], references: [chatMessages.id] }),
  user: one(users, { fields: [chatMessageReactions.userId], references: [users.id] }),
}));

export const chatWebhooksRelations = relations(chatWebhooks, ({ one }) => ({
  conversation: one(chatConversations, { fields: [chatWebhooks.conversationId], references: [chatConversations.id] }),
  tenant: one(tenants, { fields: [chatWebhooks.tenantId], references: [tenants.id] }),
}));

export const chatQuickRepliesRelations = relations(chatQuickReplies, ({ one }) => ({
  user: one(users, { fields: [chatQuickReplies.userId], references: [users.id] }),
}));

export const chatScheduledMessagesRelations = relations(chatScheduledMessages, ({ one }) => ({
  conversation: one(chatConversations, {
    fields: [chatScheduledMessages.conversationId],
    references: [chatConversations.id],
  }),
  sender: one(users, { fields: [chatScheduledMessages.senderId], references: [users.id] }),
}));

export const chatCustomEmojisRelations = relations(chatCustomEmojis, ({ one }) => ({
  user: one(users, { fields: [chatCustomEmojis.userId], references: [users.id] }),
}));

export const chatGroupInvitesRelations = relations(chatGroupInvites, ({ one }) => ({
  conversation: one(chatConversations, {
    fields: [chatGroupInvites.conversationId],
    references: [chatConversations.id],
  }),
  creator: one(users, { fields: [chatGroupInvites.createdBy], references: [users.id] }),
}));

export const chatGroupJoinRequestsRelations = relations(chatGroupJoinRequests, ({ one }) => ({
  conversation: one(chatConversations, {
    fields: [chatGroupJoinRequests.conversationId],
    references: [chatConversations.id],
  }),
  user: one(users, { fields: [chatGroupJoinRequests.userId], references: [users.id] }),
  invite: one(chatGroupInvites, { fields: [chatGroupJoinRequests.inviteId], references: [chatGroupInvites.id] }),
}));
