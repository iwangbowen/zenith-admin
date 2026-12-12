import { relations } from 'drizzle-orm';
import { cmsReleases, cmsDeployments } from '../cms-releases';
import { cmsDeliveryExpiryReceipts, cmsDeliveryRuns, cmsDeliveryStates } from '../cms-delivery';
import { asyncTasks } from '../tasks';
import { cmsResources, cmsSites } from '../cms';

export const cmsDeliveryStatesRelations = relations(cmsDeliveryStates, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsDeliveryStates.siteId], references: [cmsSites.id] }),
  latestRun: one(cmsDeliveryRuns, { fields: [cmsDeliveryStates.latestRunId], references: [cmsDeliveryRuns.id] }),
}));

export const cmsDeliveryRunsRelations = relations(cmsDeliveryRuns, ({ one }) => ({
  site: one(cmsSites, { fields: [cmsDeliveryRuns.siteId], references: [cmsSites.id] }),
  release: one(cmsReleases, { fields: [cmsDeliveryRuns.releaseId], references: [cmsReleases.id] }),
  generation: one(cmsDeployments, { fields: [cmsDeliveryRuns.generationId], references: [cmsDeployments.id] }),
  task: one(asyncTasks, { fields: [cmsDeliveryRuns.taskId], references: [asyncTasks.id] }),
}));

export const cmsDeliveryExpiryReceiptsRelations = relations(cmsDeliveryExpiryReceipts, ({ one }) => ({
  resource: one(cmsResources, { fields: [cmsDeliveryExpiryReceipts.resourceId], references: [cmsResources.id] }),
}));
