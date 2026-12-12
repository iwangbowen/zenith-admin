import { relations } from 'drizzle-orm';
import { cmsComponents, cmsComponentVersions } from '../cms-components';
import { cmsSites } from '../cms';

export const cmsComponentsRelations = relations(cmsComponents, ({ one, many }) => ({
  ownerSite: one(cmsSites, { fields: [cmsComponents.ownerSiteId], references: [cmsSites.id] }),
  versions: many(cmsComponentVersions),
}));

export const cmsComponentVersionsRelations = relations(cmsComponentVersions, ({ one }) => ({
  component: one(cmsComponents, { fields: [cmsComponentVersions.componentId], references: [cmsComponents.id] }),
}));
