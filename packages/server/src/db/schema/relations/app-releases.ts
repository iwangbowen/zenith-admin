import { relations } from 'drizzle-orm';
import { managedFiles } from '../files';
import { appArtifacts, appReleases, clientApps, clientDevices } from '../app-releases';

export const clientAppsRelations = relations(clientApps, ({ many }) => ({
  releases: many(appReleases),
  devices: many(clientDevices),
}));

export const clientDevicesRelations = relations(clientDevices, ({ one }) => ({
  app: one(clientApps, { fields: [clientDevices.appId], references: [clientApps.id] }),
}));

export const appReleasesRelations = relations(appReleases, ({ one, many }) => ({
  app: one(clientApps, { fields: [appReleases.appId], references: [clientApps.id] }),
  artifacts: many(appArtifacts),
}));

export const appArtifactsRelations = relations(appArtifacts, ({ one }) => ({
  release: one(appReleases, { fields: [appArtifacts.releaseId], references: [appReleases.id] }),
  file: one(managedFiles, { fields: [appArtifacts.fileId], references: [managedFiles.id] }),
}));
