import { relations } from 'drizzle-orm';
import { cmsReleases, cmsDeployments, cmsSiteGenerations, cmsContentSuppressions } from '../cms-releases';
import { cmsContents, cmsSites } from '../cms';

export const cmsReleasesRelations = relations(cmsReleases, ({ one, many }) => ({
  site: one(cmsSites, { fields: [cmsReleases.siteId], references: [cmsSites.id] }),
  deployments: many(cmsDeployments),
}));

export const cmsDeploymentsRelations = relations(cmsDeployments, ({ one }) => ({
  release: one(cmsReleases, { fields: [cmsDeployments.releaseId], references: [cmsReleases.id] }),
}));

export const cmsSiteGenerationsRelations = relations(cmsSiteGenerations, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsSiteGenerations.siteId], references: [cmsSites.id] }),
  deployment: one(cmsDeployments, { fields: [cmsSiteGenerations.activeGenerationId], references: [cmsDeployments.id] }),
}));

export const cmsContentSuppressionsRelations = relations(cmsContentSuppressions, ({ one }) => ({
  content: one(cmsContents, { fields: [cmsContentSuppressions.contentId], references: [cmsContents.id] }),
}));
