import { relations } from 'drizzle-orm';
import {
  cmsAssetRights,
  cmsAssetVersions,
  cmsModelVersions,
  cmsEditorialNotes,
  cmsEditorialNoteReplies,
  cmsDistributionSyncStates,
  cmsModelUniqueValues,
} from '../cms-design';
import { managedFiles } from '../files';
import { cmsContents, cmsModels, cmsResources } from '../cms';

export const cmsAssetVersionsRelations = relations(cmsAssetVersions, ({ one }) => ({
  resource: one(cmsResources, { fields: [cmsAssetVersions.resourceId], references: [cmsResources.id] }),
  file: one(managedFiles, { fields: [cmsAssetVersions.fileId], references: [managedFiles.id] }),
}));

export const cmsAssetRightsRelations = relations(cmsAssetRights, ({ one }) => ({
  resource: one(cmsResources, { fields: [cmsAssetRights.resourceId], references: [cmsResources.id] }),
}));

export const cmsModelVersionsRelations = relations(cmsModelVersions, ({ one }) => ({
  model: one(cmsModels, { fields: [cmsModelVersions.modelId], references: [cmsModels.id] }),
}));

export const cmsEditorialNotesRelations = relations(cmsEditorialNotes, ({ one, many }) => ({
  content: one(cmsContents, { fields: [cmsEditorialNotes.contentId], references: [cmsContents.id] }),
  replies: many(cmsEditorialNoteReplies),
}));

export const cmsEditorialNoteRepliesRelations = relations(cmsEditorialNoteReplies, ({ one }) => ({
  note: one(cmsEditorialNotes, { fields: [cmsEditorialNoteReplies.noteId], references: [cmsEditorialNotes.id] }),
}));

export const cmsDistributionSyncStatesRelations = relations(cmsDistributionSyncStates, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsDistributionSyncStates.contentId], references: [cmsContents.id] }),
}));

export const cmsModelUniqueValuesRelations = relations(cmsModelUniqueValues, ({ one }) => ({
  model: one(cmsModels, { fields: [cmsModelUniqueValues.modelId], references: [cmsModels.id] }),
}));
