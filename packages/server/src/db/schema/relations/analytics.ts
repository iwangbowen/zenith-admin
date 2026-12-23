import { relations } from 'drizzle-orm';
import { tenants, users } from '../core';
import {
  analyticsEventMeta,
  analyticsEventOverrides,
  analyticsExperiments,
  analyticsSegmentCampaigns,
  analyticsSites,
  analyticsSegmentMembers,
  analyticsUserProfiles,
  analyticsUserSegments,
  errorEvents,
  errorGroups,
} from '../analytics';
import { members } from '../member';

export const errorGroupsRelations = relations(errorGroups, ({ many, one }) => ({
  events: many(errorEvents),
  assignee: one(users, { fields: [errorGroups.assigneeId], references: [users.id] }),
}));

export const errorEventsRelations = relations(errorEvents, ({ one }) => ({
  group: one(errorGroups, { fields: [errorEvents.groupId], references: [errorGroups.id] }),
}));

// 站点 → 租户
export const analyticsSitesRelations = relations(analyticsSites, ({ one }) => ({
  tenant: one(tenants, { fields: [analyticsSites.tenantId], references: [tenants.id] }),
}));

export const analyticsExperimentsRelations = relations(analyticsExperiments, ({ one }) => ({
  tenant: one(tenants, { fields: [analyticsExperiments.tenantId], references: [tenants.id] }),
}));

// Tracking Plan 负责人
export const analyticsEventMetaRelations = relations(analyticsEventMeta, ({ one }) => ({
  owner: one(users, { fields: [analyticsEventMeta.ownerId], references: [users.id] }),
}));

// 租户级事件启停覆盖
export const analyticsEventOverridesRelations = relations(analyticsEventOverrides, ({ one }) => ({
  tenant: one(tenants, { fields: [analyticsEventOverrides.tenantId], references: [tenants.id] }),
}));

// 用户画像（userId / memberId 无物理外键，此处仅提供逻辑关联，供 RQB with 查询使用）
export const analyticsUserProfilesRelations = relations(analyticsUserProfiles, ({ one }) => ({
  tenant: one(tenants, { fields: [analyticsUserProfiles.tenantId], references: [tenants.id] }),
  user: one(users, { fields: [analyticsUserProfiles.userId], references: [users.id] }),
  member: one(members, { fields: [analyticsUserProfiles.memberId], references: [members.id] }),
}));

// 分群定义 ↔ 分群成员物化快照
export const analyticsUserSegmentsRelations = relations(analyticsUserSegments, ({ one, many }) => ({
  tenant: one(tenants, { fields: [analyticsUserSegments.tenantId], references: [tenants.id] }),
  members: many(analyticsSegmentMembers),
  campaigns: many(analyticsSegmentCampaigns),
}));

export const analyticsSegmentMembersRelations = relations(analyticsSegmentMembers, ({ one }) => ({
  segment: one(analyticsUserSegments, {
    fields: [analyticsSegmentMembers.segmentId],
    references: [analyticsUserSegments.id],
  }),
  tenant: one(tenants, { fields: [analyticsSegmentMembers.tenantId], references: [tenants.id] }),
  member: one(members, { fields: [analyticsSegmentMembers.memberId], references: [members.id] }),
}));

export const analyticsSegmentCampaignsRelations = relations(analyticsSegmentCampaigns, ({ one }) => ({
  segment: one(analyticsUserSegments, {
    fields: [analyticsSegmentCampaigns.segmentId],
    references: [analyticsUserSegments.id],
  }),
  tenant: one(tenants, { fields: [analyticsSegmentCampaigns.tenantId], references: [tenants.id] }),
}));
