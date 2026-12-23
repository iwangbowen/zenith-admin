// 门面：实现已拆分至同目录 render-assets.ts / page-renderers.ts / site-router.ts，此处仅再导出以保持既有导入路径不变。
export {
  channelUrl,
  contentUrl,
  customPagePath,
  customPageUrl,
  ensureSiteIslandsAsset,
  ensureSiteThemeCssAsset,
  mergeSeo,
  siteOrigin,
  splitBodyPages,
  tagUrl,
  type CmsUrlChannel,
  type RenderResult,
} from './render-assets';
export {
  createCmsThemeDataApi,
  renderChannelPage,
  renderCmsWidgetThemePreview,
  renderContentPreviewPage,
  renderCustomPage,
  renderDetailPage,
  renderHomePage,
  renderInteractionPage,
  renderNotFound,
  renderSearchPage,
} from './page-renderers';
export {
  countContentBodyPages,
  findChannelByPath,
  findChannelByPathPrefix,
  findTagBySlug,
  generateRssXml,
  listSiteTags,
  renderSitePath,
  renderTagPage,
} from './site-router';
