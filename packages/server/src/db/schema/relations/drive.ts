import { relations } from 'drizzle-orm';
import { departments, tenants, users } from '../core';
import { managedFiles } from '../files';
import {
  driveActivities,
  driveFileVersions,
  driveNodeComments,
  driveNodePermissions,
  driveNodeProfiles,
  driveNodeRenditions,
  driveNodes,
  driveNodeStars,
  driveNodeSubscriptions,
  driveNodeTags,
  driveNodeTexts,
  driveRecentAccess,
  driveShareAccessLogs,
  driveShareLinks,
  driveSpaceMembers,
  driveSpaces,
  driveTags,
} from '../drive';

export const driveSpacesRelations = relations(driveSpaces, ({ one, many }) => ({
  owner: one(users, { fields: [driveSpaces.ownerId], references: [users.id] }),
  department: one(departments, { fields: [driveSpaces.departmentId], references: [departments.id] }),
  tenant: one(tenants, { fields: [driveSpaces.tenantId], references: [tenants.id] }),
  members: many(driveSpaceMembers),
  nodes: many(driveNodes),
  tags: many(driveTags),
}));

export const driveSpaceMembersRelations = relations(driveSpaceMembers, ({ one }) => ({
  space: one(driveSpaces, { fields: [driveSpaceMembers.spaceId], references: [driveSpaces.id] }),
}));

export const driveNodesRelations = relations(driveNodes, ({ one, many }) => ({
  space: one(driveSpaces, { fields: [driveNodes.spaceId], references: [driveSpaces.id] }),
  parent: one(driveNodes, {
    fields: [driveNodes.parentId],
    references: [driveNodes.id],
    relationName: 'driveNodeParent',
  }),
  children: many(driveNodes, { relationName: 'driveNodeParent' }),
  file: one(managedFiles, {
    fields: [driveNodes.fileId],
    references: [managedFiles.id],
    relationName: 'driveNodeFile',
  }),
  lockedByUser: one(users, {
    fields: [driveNodes.lockedBy],
    references: [users.id],
    relationName: 'driveNodeLockedBy',
  }),
  deletedByUser: one(users, {
    fields: [driveNodes.deletedBy],
    references: [users.id],
    relationName: 'driveNodeDeletedBy',
  }),
  createdByUser: one(users, {
    fields: [driveNodes.createdBy],
    references: [users.id],
    relationName: 'driveNodeCreatedBy',
  }),
  updatedByUser: one(users, {
    fields: [driveNodes.updatedBy],
    references: [users.id],
    relationName: 'driveNodeUpdatedBy',
  }),
  permissions: many(driveNodePermissions),
  versions: many(driveFileVersions),
  shareLinks: many(driveShareLinks),
  nodeTags: many(driveNodeTags),
  comments: many(driveNodeComments),
  renditions: many(driveNodeRenditions),
  subscriptions: many(driveNodeSubscriptions),
  profile: one(driveNodeProfiles, { fields: [driveNodes.id], references: [driveNodeProfiles.nodeId] }),
  text: one(driveNodeTexts, { fields: [driveNodes.id], references: [driveNodeTexts.nodeId] }),
}));

export const driveNodeProfilesRelations = relations(driveNodeProfiles, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeProfiles.nodeId], references: [driveNodes.id] }),
}));

export const driveNodeSubscriptionsRelations = relations(driveNodeSubscriptions, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeSubscriptions.nodeId], references: [driveNodes.id] }),
  user: one(users, { fields: [driveNodeSubscriptions.userId], references: [users.id] }),
}));

export const driveNodeRenditionsRelations = relations(driveNodeRenditions, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeRenditions.nodeId], references: [driveNodes.id] }),
  file: one(managedFiles, { fields: [driveNodeRenditions.fileId], references: [managedFiles.id] }),
}));

export const driveNodePermissionsRelations = relations(driveNodePermissions, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodePermissions.nodeId], references: [driveNodes.id] }),
}));

export const driveFileVersionsRelations = relations(driveFileVersions, ({ one }) => ({
  node: one(driveNodes, { fields: [driveFileVersions.nodeId], references: [driveNodes.id] }),
  file: one(managedFiles, { fields: [driveFileVersions.fileId], references: [managedFiles.id] }),
  author: one(users, { fields: [driveFileVersions.authorId], references: [users.id] }),
}));

export const driveShareLinksRelations = relations(driveShareLinks, ({ one, many }) => ({
  node: one(driveNodes, { fields: [driveShareLinks.nodeId], references: [driveNodes.id] }),
  createdByUser: one(users, { fields: [driveShareLinks.createdBy], references: [users.id] }),
  accessLogs: many(driveShareAccessLogs),
}));

export const driveShareAccessLogsRelations = relations(driveShareAccessLogs, ({ one }) => ({
  share: one(driveShareLinks, { fields: [driveShareAccessLogs.shareId], references: [driveShareLinks.id] }),
}));

export const driveActivitiesRelations = relations(driveActivities, ({ one }) => ({
  node: one(driveNodes, { fields: [driveActivities.nodeId], references: [driveNodes.id] }),
  actor: one(users, { fields: [driveActivities.actorId], references: [users.id] }),
}));

export const driveNodeStarsRelations = relations(driveNodeStars, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeStars.nodeId], references: [driveNodes.id] }),
  user: one(users, { fields: [driveNodeStars.userId], references: [users.id] }),
}));

export const driveRecentAccessRelations = relations(driveRecentAccess, ({ one }) => ({
  node: one(driveNodes, { fields: [driveRecentAccess.nodeId], references: [driveNodes.id] }),
  user: one(users, { fields: [driveRecentAccess.userId], references: [users.id] }),
}));

export const driveTagsRelations = relations(driveTags, ({ one, many }) => ({
  space: one(driveSpaces, { fields: [driveTags.spaceId], references: [driveSpaces.id] }),
  nodeTags: many(driveNodeTags),
}));

export const driveNodeTagsRelations = relations(driveNodeTags, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeTags.nodeId], references: [driveNodes.id] }),
  tag: one(driveTags, { fields: [driveNodeTags.tagId], references: [driveTags.id] }),
}));

export const driveNodeCommentsRelations = relations(driveNodeComments, ({ one, many }) => ({
  node: one(driveNodes, { fields: [driveNodeComments.nodeId], references: [driveNodes.id] }),
  author: one(users, { fields: [driveNodeComments.authorId], references: [users.id] }),
  parent: one(driveNodeComments, {
    fields: [driveNodeComments.parentId],
    references: [driveNodeComments.id],
    relationName: 'driveCommentParent',
  }),
  replies: many(driveNodeComments, { relationName: 'driveCommentParent' }),
}));

export const driveNodeTextsRelations = relations(driveNodeTexts, ({ one }) => ({
  node: one(driveNodes, { fields: [driveNodeTexts.nodeId], references: [driveNodes.id] }),
}));
