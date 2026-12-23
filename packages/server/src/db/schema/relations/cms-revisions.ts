import { relations } from 'drizzle-orm';
import {
  cmsContentRevisions,
  cmsContentWorkingCopies,
  cmsContentRevisionApprovals,
  cmsContentReviewRevisions,
  cmsContentPreviewGrants,
} from '../cms-revisions';
import { cmsContents } from '../cms';

export const cmsContentRevisionsRelations = relations(cmsContentRevisions, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentRevisions.contentId], references: [cmsContents.id] }),
}));

export const cmsContentWorkingCopiesRelations = relations(cmsContentWorkingCopies, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentWorkingCopies.contentId], references: [cmsContents.id] }),
}));

export const cmsContentRevisionApprovalsRelations = relations(cmsContentRevisionApprovals, ({ one }) => ({
  revision: one(cmsContentRevisions, {
    fields: [cmsContentRevisionApprovals.revisionId],
    references: [cmsContentRevisions.id],
  }),
}));

export const cmsContentReviewRevisionsRelations = relations(cmsContentReviewRevisions, ({ one }) => ({
  revision: one(cmsContentRevisions, {
    fields: [cmsContentReviewRevisions.revisionId],
    references: [cmsContentRevisions.id],
  }),
}));

export const cmsContentPreviewGrantsRelations = relations(cmsContentPreviewGrants, ({ one }) => ({
  revision: one(cmsContentRevisions, {
    fields: [cmsContentPreviewGrants.revisionId],
    references: [cmsContentRevisions.id],
  }),
}));
