import { relations } from 'drizzle-orm';
import { cmsAssetVersions } from '../cms-design';
import { users } from '../core';
import { asyncTasks } from '../tasks';
import { members } from '../member';
import {
  cmsAdEvents,
  cmsAds,
  cmsAdSlots,
  cmsChannelUsers,
  cmsChannels,
  cmsComments,
  cmsContentChannels,
  cmsContentFavorites,
  cmsContentLikes,
  cmsContentOpLogs,
  cmsContentRelations,
  cmsContents,
  cmsContentTags,
  cmsContentVersions,
  cmsDistributionRules,
  cmsForms,
  cmsFormSubmissions,
  cmsFriendLinks,
  cmsHotwordGroups,
  cmsHotwords,
  cmsInteractionAnswers,
  cmsInteractionQuestions,
  cmsInteractionResponses,
  cmsInteractions,
  cmsLinkWords,
  cmsMemberSubscriptions,
  cmsMemberViewHistory,
  cmsModelFields,
  cmsModels,
  cmsPageBlockAcls,
  cmsPages,
  cmsPagePresets,
  cmsPagePresetVersions,
  cmsPublishArtifacts,
  cmsPushLogs,
  cmsRedirects,
  cmsResourceFolders,
  cmsResourceRefs,
  cmsResources,
  cmsSearchWords,
  cmsSiteInheritances,
  cmsSites,
  cmsSiteUsers,
  cmsOpenAppGrants,
  cmsContentTombstones,
  cmsWidgets,
  cmsWidgetRefs,
  cmsWidgetSourceRefs,
  cmsTags,
  cmsVocabularies,
} from '../cms';

export const cmsSitesRelations = relations(cmsSites, ({ one, many }) => ({
  parent: one(cmsSites, { fields: [cmsSites.parentId], references: [cmsSites.id], relationName: 'cmsSiteHierarchy' }),
  children: many(cmsSites, { relationName: 'cmsSiteHierarchy' }),
  inheritance: one(cmsSiteInheritances, { fields: [cmsSites.id], references: [cmsSiteInheritances.siteId] }),
  channels: many(cmsChannels),
  contents: many(cmsContents),
  tags: many(cmsTags),
  friendLinks: many(cmsFriendLinks),
  resourceFolders: many(cmsResourceFolders),
  resources: many(cmsResources),
  searchWords: many(cmsSearchWords),
  hotwordGroups: many(cmsHotwordGroups),
  hotwords: many(cmsHotwords),
  publishArtifacts: many(cmsPublishArtifacts),
  interactions: many(cmsInteractions),
  subscriptions: many(cmsMemberSubscriptions),
  adEvents: many(cmsAdEvents),
  pages: many(cmsPages),
  pagePresets: many(cmsPagePresets),
  pagePresetVersions: many(cmsPagePresetVersions),
  widgets: many(cmsWidgets),
  sourceDistributionRules: many(cmsDistributionRules, { relationName: 'cmsDistributionSourceSite' }),
  targetDistributionRules: many(cmsDistributionRules, { relationName: 'cmsDistributionTargetSite' }),
}));

export const cmsSiteInheritancesRelations = relations(cmsSiteInheritances, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsSiteInheritances.siteId], references: [cmsSites.id] }),
}));

export const cmsPublishArtifactsRelations = relations(cmsPublishArtifacts, ({ one }) => ({
  task: one(asyncTasks, { fields: [cmsPublishArtifacts.taskId], references: [asyncTasks.id] }),
  site: one(cmsSites, { fields: [cmsPublishArtifacts.siteId], references: [cmsSites.id] }),
  content: one(cmsContents, { fields: [cmsPublishArtifacts.contentId], references: [cmsContents.id] }),
  channel: one(cmsChannels, { fields: [cmsPublishArtifacts.channelId], references: [cmsChannels.id] }),
  page: one(cmsPages, { fields: [cmsPublishArtifacts.pageId], references: [cmsPages.id] }),
}));

export const cmsModelsRelations = relations(cmsModels, ({ many }) => ({
  fields: many(cmsModelFields),
  channels: many(cmsChannels),
  contents: many(cmsContents),
}));

export const cmsModelFieldsRelations = relations(cmsModelFields, ({ one }) => ({
  model: one(cmsModels, { fields: [cmsModelFields.modelId], references: [cmsModels.id] }),
}));

export const cmsChannelsRelations = relations(cmsChannels, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsChannels.siteId], references: [cmsSites.id] }),
  model: one(cmsModels, { fields: [cmsChannels.modelId], references: [cmsModels.id] }),
  contents: many(cmsContents),
  sourceDistributionRules: many(cmsDistributionRules, { relationName: 'cmsDistributionSourceChannel' }),
  targetDistributionRules: many(cmsDistributionRules, { relationName: 'cmsDistributionTargetChannel' }),
}));

export const cmsDistributionRulesRelations = relations(cmsDistributionRules, ({ one, many }) => ({
  sourceSite: one(cmsSites, {
    fields: [cmsDistributionRules.sourceSiteId],
    references: [cmsSites.id],
    relationName: 'cmsDistributionSourceSite',
  }),
  sourceChannel: one(cmsChannels, {
    fields: [cmsDistributionRules.sourceChannelId],
    references: [cmsChannels.id],
    relationName: 'cmsDistributionSourceChannel',
  }),
  targetSite: one(cmsSites, {
    fields: [cmsDistributionRules.targetSiteId],
    references: [cmsSites.id],
    relationName: 'cmsDistributionTargetSite',
  }),
  targetChannel: one(cmsChannels, {
    fields: [cmsDistributionRules.targetChannelId],
    references: [cmsChannels.id],
    relationName: 'cmsDistributionTargetChannel',
  }),
  materializedContents: many(cmsContents),
}));

export const cmsContentsRelations = relations(cmsContents, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsContents.siteId], references: [cmsSites.id] }),
  channel: one(cmsChannels, { fields: [cmsContents.channelId], references: [cmsChannels.id] }),
  model: one(cmsModels, { fields: [cmsContents.modelId], references: [cmsModels.id] }),
  contentTags: many(cmsContentTags),
  extraChannels: many(cmsContentChannels),
  relatedContents: many(cmsContentRelations, { relationName: 'cmsContentRelationsSource' }),
  createdByUser: one(users, {
    fields: [cmsContents.createdBy],
    references: [users.id],
    relationName: 'cmsContentCreatedBy',
  }),
  lockedByUser: one(users, {
    fields: [cmsContents.lockedBy],
    references: [users.id],
    relationName: 'cmsContentLockedBy',
  }),
  mappingSource: one(cmsContents, {
    fields: [cmsContents.mappingSourceId],
    references: [cmsContents.id],
    relationName: 'cmsContentMapping',
  }),
  mappedCopies: many(cmsContents, { relationName: 'cmsContentMapping' }),
  distributionRule: one(cmsDistributionRules, {
    fields: [cmsContents.distributionRuleId],
    references: [cmsDistributionRules.id],
  }),
  distributionSource: one(cmsContents, {
    fields: [cmsContents.distributionSourceId],
    references: [cmsContents.id],
    relationName: 'cmsContentDistribution',
  }),
  distributedCopies: many(cmsContents, { relationName: 'cmsContentDistribution' }),
  opLogs: many(cmsContentOpLogs),
}));

export const cmsContentOpLogsRelations = relations(cmsContentOpLogs, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentOpLogs.contentId], references: [cmsContents.id] }),
  operator: one(users, { fields: [cmsContentOpLogs.operatorId], references: [users.id] }),
}));

export const cmsContentLikesRelations = relations(cmsContentLikes, ({ one }) => ({
  member: one(members, { fields: [cmsContentLikes.memberId], references: [members.id] }),
  content: one(cmsContents, { fields: [cmsContentLikes.contentId], references: [cmsContents.id] }),
}));

export const cmsContentFavoritesRelations = relations(cmsContentFavorites, ({ one }) => ({
  member: one(members, { fields: [cmsContentFavorites.memberId], references: [members.id] }),
  content: one(cmsContents, { fields: [cmsContentFavorites.contentId], references: [cmsContents.id] }),
}));

export const cmsMemberViewHistoryRelations = relations(cmsMemberViewHistory, ({ one }) => ({
  member: one(members, { fields: [cmsMemberViewHistory.memberId], references: [members.id] }),
  content: one(cmsContents, { fields: [cmsMemberViewHistory.contentId], references: [cmsContents.id] }),
  site: one(cmsSites, { fields: [cmsMemberViewHistory.siteId], references: [cmsSites.id] }),
}));

export const cmsMemberSubscriptionsRelations = relations(cmsMemberSubscriptions, ({ one }) => ({
  member: one(members, { fields: [cmsMemberSubscriptions.memberId], references: [members.id] }),
  site: one(cmsSites, { fields: [cmsMemberSubscriptions.siteId], references: [cmsSites.id] }),
}));

export const cmsInteractionsRelations = relations(cmsInteractions, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsInteractions.siteId], references: [cmsSites.id] }),
  questions: many(cmsInteractionQuestions),
  responses: many(cmsInteractionResponses),
}));

export const cmsInteractionQuestionsRelations = relations(cmsInteractionQuestions, ({ one, many }) => ({
  interaction: one(cmsInteractions, {
    fields: [cmsInteractionQuestions.interactionId],
    references: [cmsInteractions.id],
  }),
  answers: many(cmsInteractionAnswers),
}));

export const cmsInteractionResponsesRelations = relations(cmsInteractionResponses, ({ one, many }) => ({
  interaction: one(cmsInteractions, {
    fields: [cmsInteractionResponses.interactionId],
    references: [cmsInteractions.id],
  }),
  member: one(members, { fields: [cmsInteractionResponses.memberId], references: [members.id] }),
  answers: many(cmsInteractionAnswers),
}));

export const cmsInteractionAnswersRelations = relations(cmsInteractionAnswers, ({ one }) => ({
  response: one(cmsInteractionResponses, {
    fields: [cmsInteractionAnswers.responseId],
    references: [cmsInteractionResponses.id],
  }),
  question: one(cmsInteractionQuestions, {
    fields: [cmsInteractionAnswers.questionId],
    references: [cmsInteractionQuestions.id],
  }),
}));

export const cmsContentChannelsRelations = relations(cmsContentChannels, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentChannels.contentId], references: [cmsContents.id] }),
  channel: one(cmsChannels, { fields: [cmsContentChannels.channelId], references: [cmsChannels.id] }),
}));

export const cmsContentRelationsRelations = relations(cmsContentRelations, ({ one }) => ({
  content: one(cmsContents, {
    fields: [cmsContentRelations.contentId],
    references: [cmsContents.id],
    relationName: 'cmsContentRelationsSource',
  }),
  related: one(cmsContents, {
    fields: [cmsContentRelations.relatedId],
    references: [cmsContents.id],
    relationName: 'cmsContentRelationsTarget',
  }),
}));

export const cmsContentTagsRelations = relations(cmsContentTags, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentTags.contentId], references: [cmsContents.id] }),
  tag: one(cmsTags, { fields: [cmsContentTags.tagId], references: [cmsTags.id] }),
}));

export const cmsVocabulariesRelations = relations(cmsVocabularies, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsVocabularies.siteId], references: [cmsSites.id] }),
  terms: many(cmsTags),
}));

export const cmsTagsRelations = relations(cmsTags, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsTags.siteId], references: [cmsSites.id] }),
  contentTags: many(cmsContentTags),
  vocabulary: one(cmsVocabularies, { fields: [cmsTags.vocabularyId], references: [cmsVocabularies.id] }),
  parent: one(cmsTags, { fields: [cmsTags.parentId], references: [cmsTags.id], relationName: 'cmsTermTree' }),
  children: many(cmsTags, { relationName: 'cmsTermTree' }),
}));

export const cmsFriendLinksRelations = relations(cmsFriendLinks, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsFriendLinks.siteId], references: [cmsSites.id] }),
}));

export const cmsContentVersionsRelations = relations(cmsContentVersions, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentVersions.contentId], references: [cmsContents.id] }),
  createdByUser: one(users, {
    fields: [cmsContentVersions.createdBy],
    references: [users.id],
    relationName: 'cmsContentVersionCreatedBy',
  }),
}));

export const cmsRedirectsRelations = relations(cmsRedirects, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsRedirects.siteId], references: [cmsSites.id] }),
}));

export const cmsLinkWordsRelations = relations(cmsLinkWords, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsLinkWords.siteId], references: [cmsSites.id] }),
}));

export const cmsCommentsRelations = relations(cmsComments, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsComments.siteId], references: [cmsSites.id] }),
  // 关系名不能叫 content：会与评论正文列 content 同名，RQB with 时覆盖正文字段
  targetContent: one(cmsContents, { fields: [cmsComments.contentId], references: [cmsContents.id] }),
}));

export const cmsAdSlotsRelations = relations(cmsAdSlots, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsAdSlots.siteId], references: [cmsSites.id] }),
  ads: many(cmsAds),
}));

export const cmsAdsRelations = relations(cmsAds, ({ one }) => ({
  slot: one(cmsAdSlots, { fields: [cmsAds.slotId], references: [cmsAdSlots.id] }),
}));

export const cmsAdEventsRelations = relations(cmsAdEvents, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsAdEvents.siteId], references: [cmsSites.id] }),
  ad: one(cmsAds, { fields: [cmsAdEvents.adId], references: [cmsAds.id] }),
  slot: one(cmsAdSlots, { fields: [cmsAdEvents.slotId], references: [cmsAdSlots.id] }),
  member: one(members, { fields: [cmsAdEvents.memberId], references: [members.id] }),
}));

export const cmsPagesRelations = relations(cmsPages, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsPages.siteId], references: [cmsSites.id] }),
  blockAcls: many(cmsPageBlockAcls),
}));

export const cmsPagePresetsRelations = relations(cmsPagePresets, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsPagePresets.siteId], references: [cmsSites.id] }),
  versions: many(cmsPagePresetVersions),
}));

export const cmsPagePresetVersionsRelations = relations(cmsPagePresetVersions, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsPagePresetVersions.siteId], references: [cmsSites.id] }),
  preset: one(cmsPagePresets, { fields: [cmsPagePresetVersions.presetId], references: [cmsPagePresets.id] }),
}));

export const cmsWidgetsRelations = relations(cmsWidgets, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsWidgets.siteId], references: [cmsSites.id] }),
  refs: many(cmsWidgetRefs),
  sourceRefs: many(cmsWidgetSourceRefs),
}));

export const cmsWidgetRefsRelations = relations(cmsWidgetRefs, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsWidgetRefs.siteId], references: [cmsSites.id] }),
  widget: one(cmsWidgets, { fields: [cmsWidgetRefs.widgetId], references: [cmsWidgets.id] }),
}));

export const cmsWidgetSourceRefsRelations = relations(cmsWidgetSourceRefs, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsWidgetSourceRefs.siteId], references: [cmsSites.id] }),
  widget: one(cmsWidgets, { fields: [cmsWidgetSourceRefs.widgetId], references: [cmsWidgets.id] }),
}));

export const cmsPageBlockAclsRelations = relations(cmsPageBlockAcls, ({ one }) => ({
  page: one(cmsPages, { fields: [cmsPageBlockAcls.pageId], references: [cmsPages.id] }),
}));

export const cmsFormsRelations = relations(cmsForms, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsForms.siteId], references: [cmsSites.id] }),
  submissions: many(cmsFormSubmissions),
}));

export const cmsFormSubmissionsRelations = relations(cmsFormSubmissions, ({ one }) => ({
  form: one(cmsForms, { fields: [cmsFormSubmissions.formId], references: [cmsForms.id] }),
}));

export const cmsPushLogsRelations = relations(cmsPushLogs, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsPushLogs.siteId], references: [cmsSites.id] }),
}));

export const cmsSiteUsersRelations = relations(cmsSiteUsers, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsSiteUsers.siteId], references: [cmsSites.id] }),
  user: one(users, { fields: [cmsSiteUsers.userId], references: [users.id], relationName: 'cmsSiteUserUser' }),
}));

export const cmsChannelUsersRelations = relations(cmsChannelUsers, ({ one }) => ({
  channel: one(cmsChannels, { fields: [cmsChannelUsers.channelId], references: [cmsChannels.id] }),
  user: one(users, { fields: [cmsChannelUsers.userId], references: [users.id], relationName: 'cmsChannelUserUser' }),
}));

export const cmsResourceFoldersRelations = relations(cmsResourceFolders, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsResourceFolders.siteId], references: [cmsSites.id] }),
  parent: one(cmsResourceFolders, {
    fields: [cmsResourceFolders.parentId],
    references: [cmsResourceFolders.id],
    relationName: 'cmsResourceFolderTree',
  }),
  children: many(cmsResourceFolders, { relationName: 'cmsResourceFolderTree' }),
  resources: many(cmsResources),
}));

export const cmsResourcesRelations = relations(cmsResources, ({ one, many }) => ({
  versions: many(cmsAssetVersions),
  site: one(cmsSites, { fields: [cmsResources.siteId], references: [cmsSites.id] }),
  folder: one(cmsResourceFolders, { fields: [cmsResources.folderId], references: [cmsResourceFolders.id] }),
  refs: many(cmsResourceRefs),
}));

export const cmsResourceRefsRelations = relations(cmsResourceRefs, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsResourceRefs.siteId], references: [cmsSites.id] }),
  resource: one(cmsResources, { fields: [cmsResourceRefs.resourceId], references: [cmsResources.id] }),
}));

export const cmsOpenAppGrantsRelations = relations(cmsOpenAppGrants, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsOpenAppGrants.siteId], references: [cmsSites.id] }),
}));

export const cmsContentTombstonesRelations = relations(cmsContentTombstones, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsContentTombstones.siteId], references: [cmsSites.id] }),
}));

export const cmsSearchWordsRelations = relations(cmsSearchWords, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsSearchWords.siteId], references: [cmsSites.id] }),
}));

export const cmsHotwordGroupsRelations = relations(cmsHotwordGroups, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsHotwordGroups.siteId], references: [cmsSites.id] }),
  hotwords: many(cmsHotwords),
}));

export const cmsHotwordsRelations = relations(cmsHotwords, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsHotwords.siteId], references: [cmsSites.id] }),
  group: one(cmsHotwordGroups, { fields: [cmsHotwords.groupId], references: [cmsHotwordGroups.id] }),
}));
