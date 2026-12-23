import { relations } from 'drizzle-orm';
import { users } from '../core';
import {
  channelAutoReplies,
  channelConversations,
  channelMenus,
  channelMessages,
  channelMessageTargets,
  channelQuickReplies,
  channels,
  channelSubscriptions,
} from '../channels';

export const channelsRelations = relations(channels, ({ many }) => ({
  messages: many(channelMessages),
  subscriptions: many(channelSubscriptions),
}));

export const channelMessagesRelations = relations(channelMessages, ({ one, many }) => ({
  channel: one(channels, { fields: [channelMessages.channelId], references: [channels.id] }),
  publishedBy: one(users, { fields: [channelMessages.publishedById], references: [users.id] }),
  targets: many(channelMessageTargets),
}));

export const channelSubscriptionsRelations = relations(channelSubscriptions, ({ one }) => ({
  channel: one(channels, { fields: [channelSubscriptions.channelId], references: [channels.id] }),
  user: one(users, { fields: [channelSubscriptions.userId], references: [users.id] }),
}));

export const channelMessageTargetsRelations = relations(channelMessageTargets, ({ one }) => ({
  message: one(channelMessages, { fields: [channelMessageTargets.messageId], references: [channelMessages.id] }),
  user: one(users, { fields: [channelMessageTargets.userId], references: [users.id] }),
}));

export const channelMenusRelations = relations(channelMenus, ({ one }) => ({
  channel: one(channels, { fields: [channelMenus.channelId], references: [channels.id] }),
}));

export const channelAutoRepliesRelations = relations(channelAutoReplies, ({ one }) => ({
  channel: one(channels, { fields: [channelAutoReplies.channelId], references: [channels.id] }),
}));

export const channelQuickRepliesRelations = relations(channelQuickReplies, ({ one }) => ({
  channel: one(channels, { fields: [channelQuickReplies.channelId], references: [channels.id] }),
}));

export const channelConversationsRelations = relations(channelConversations, ({ one }) => ({
  channel: one(channels, { fields: [channelConversations.channelId], references: [channels.id] }),
  user: one(users, { fields: [channelConversations.userId], references: [users.id] }),
  assignee: one(users, { fields: [channelConversations.assigneeId], references: [users.id] }),
}));
