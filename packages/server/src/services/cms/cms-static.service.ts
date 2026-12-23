/** CMS 静态服务 barrel：实现按职责拆在 ./cms-static/ 子目录，本文件保持原公开导出面。 */
export {
  readStaticFile,
  writeStaticFile,
  deleteStaticFile,
  clearSiteStatic,
  pruneOrphanStaticFiles,
} from './cms-static/storage';
export {
  ensureCmsStaticBuildAccess,
  isCmsStaticArtifactCurrent,
  assertCmsHybridWriteSafe,
} from './cms-static/freshness';
export { generateSitemapXml, buildRobotsTxt } from './cms-static/sitemap';
export {
  resolveChannelStaticMode,
  isChannelDynamic,
  refreshHomeStatic,
  refreshContentStatic,
  applyCmsContentPublishSnapshot,
  triggerContentStaticRefresh,
  refreshCustomPageStatic,
  triggerCustomPageStaticRefresh,
  refreshChannelStatic,
  buildSiteStatic,
} from './cms-static/refresh';
export type { FullBuildProgress, CmsStaticBuildCheckpoint, CmsStaticBuildOptions } from './cms-static/refresh';
export {
  CMS_STATIC_ROOT,
  isStrictlyWithin,
  pathToStaticFile,
  resolveStaticFile,
  siteStaticDir,
} from './cms-static-path';
