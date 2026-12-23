import { createLabelOptionsFromMap } from '../core/enum-options';
// ─── CMS 内容管理 ─────────────────────────────────────────────────────────────
export const CMS_STATIC_MODES = ['dynamic', 'hybrid', 'static'] as const;

/** Write-only CMS setting placeholder; never represents the stored secret value. */
export const CMS_SECRET_MASK = '********';

/** 站群层级硬上限（根站点深度为 1）。 */
export const CMS_SITE_MAX_DEPTH = 8;

/** 可逐项显式继承的站点配置。 */
export const CMS_SITE_INHERITABLE_FIELDS = [
  'seoTitle',
  'seoKeywords',
  'seoDescription',
  'staticMode',
  'reviewMode',
  'webhook',
  'cdn',
  'theme',
  'themeConfig',
  'templates',
] as const;

export const CMS_SITE_INHERITABLE_FIELD_LABELS: Record<(typeof CMS_SITE_INHERITABLE_FIELDS)[number], string> = {
  seoTitle: 'SEO 标题',
  seoKeywords: 'SEO 关键词',
  seoDescription: 'SEO 描述',
  staticMode: '静态化模式',
  reviewMode: '审核模式',
  webhook: 'Webhook',
  cdn: 'CDN 刷新',
  theme: '活动主题',
  themeConfig: '主题参数',
  templates: '默认模板',
};

export const CMS_DISTRIBUTION_MODES = ['copy', 'mapping', 'scheduled'] as const;

export const CMS_DISTRIBUTION_MODE_LABELS: Record<(typeof CMS_DISTRIBUTION_MODES)[number], string> = {
  copy: '一次性复制',
  mapping: '映射跟随',
  scheduled: '定时同步',
};

export const CMS_DISTRIBUTION_CONFLICT_STRATEGIES = ['skip', 'overwrite', 'create-new'] as const;

export const CMS_DISTRIBUTION_CONFLICT_STRATEGY_LABELS: Record<
  (typeof CMS_DISTRIBUTION_CONFLICT_STRATEGIES)[number],
  string
> = {
  skip: '跳过冲突',
  overwrite: '覆盖目标',
  'create-new': '创建新内容',
};

export const CMS_DISTRIBUTION_RUN_OUTCOMES = ['success', 'skipped', 'conflict', 'failed'] as const;

/** 分发同步任务的触发方式 */
export const CMS_DISTRIBUTION_RUN_TRIGGERS = ['manual', 'scheduled', 'mapping-update'] as const;

export const CMS_DISTRIBUTION_RUN_OUTCOME_LABELS: Record<(typeof CMS_DISTRIBUTION_RUN_OUTCOMES)[number], string> = {
  success: '成功',
  skipped: '跳过',
  conflict: '冲突',
  failed: '失败',
};

export const CMS_DISTRIBUTION_TASK_STATUSES = ['pending', 'running', 'success', 'failed', 'cancelled'] as const;

export const CMS_DISTRIBUTION_TASK_STATUS_LABELS: Record<(typeof CMS_DISTRIBUTION_TASK_STATUSES)[number], string> = {
  pending: '等待中',
  running: '进行中',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
};

export const CMS_STATIC_MODE_LABELS: Record<(typeof CMS_STATIC_MODES)[number], string> = {
  dynamic: '动态渲染',
  hybrid: '混合（推荐）',
  static: '全静态',
};

/** 栏目静态化模式：inherit=跟随站点，其余覆盖站点设置 */
export const CMS_CHANNEL_STATIC_MODES = ['inherit', 'dynamic', 'hybrid', 'static'] as const;

export const CMS_CHANNEL_STATIC_MODE_LABELS: Record<(typeof CMS_CHANNEL_STATIC_MODES)[number], string> = {
  inherit: '跟随站点',
  dynamic: '动态渲染',
  hybrid: '混合',
  static: '全静态',
};

/**
 * 详情页静态产物的目录归档策略（在栏目路径之后追加一级目录）。
 * 用于把海量内容打散到多目录，避免单目录文件过多拖慢文件系统。
 * 内容自定义 staticPath 优先级更高，设了就完全绕过本规则。
 */
export const CMS_CHANNEL_DETAIL_PATH_RULES = ['none', 'year', 'month', 'date', 'dateStr', 'idHash'] as const;

export const CMS_CHANNEL_DETAIL_PATH_RULE_LABELS: Record<(typeof CMS_CHANNEL_DETAIL_PATH_RULES)[number], string> = {
  none: '不归档（栏目目录下）',
  year: '按年（2026/）',
  month: '按年月（2026/7/）',
  date: '按年月日（2026/7/25/）',
  dateStr: '按日期串（2026-07-25/）',
  idHash: '按 ID 散列（0-9 分桶）',
};

/** 内容标题样式可选色（空 = 主题默认色） */
export const CMS_TITLE_STYLE_COLORS = ['#d93026', '#0064fa', '#1f8f3c', '#f5a623', '#8a2be2'] as const;

/** 模型字段选项来源：manual=手工维护，dict=引用系统字典（随字典自动更新） */
export const CMS_FIELD_OPTION_SOURCES = ['manual', 'dict'] as const;

export const CMS_FIELD_OPTION_SOURCE_LABELS: Record<(typeof CMS_FIELD_OPTION_SOURCES)[number], string> = {
  manual: '手工维护',
  dict: '引用系统字典',
};

/** 需要选项的字段类型（仅这些类型才展示选项来源配置） */
export const CMS_FIELD_TYPES_WITH_OPTIONS = ['select', 'radio', 'checkbox'] as const;

/** 站点内容策略（存 cms_sites.settings JSONB，逐项默认值见 CMS_SITE_OPS_DEFAULTS） */
export const CMS_SITE_OPS_SETTING_KEYS = [
  'publishedContentEditable',
  'recycleKeepDays',
  'maxPageOnContentPublish',
  'autoReplaceSensitiveWords',
  'autoReplaceErrorProneWords',
  'autoCoverFromBody',
  'openApiPublishEnabled',
] as const;

export const CMS_SITE_OPS_DEFAULTS = {
  /** 已发布内容是否允许直接编辑（关闭后需先下线） */
  publishedContentEditable: true,
  /** 回收站保留天数（0 = 永久保留，不自动清理） */
  recycleKeepDays: 30,
  /** 单内容发布时重建所属栏目列表页的页数上限（0 = 全部重建） */
  maxPageOnContentPublish: 0,
  /** 内容保存时按敏感词库自动替换 */
  autoReplaceSensitiveWords: false,
  /** 内容保存时按易错词库自动替换 */
  autoReplaceErrorProneWords: false,
  /** 未填封面时自动提取正文首图作为封面 */
  autoCoverFromBody: false,
  /**
   * 是否允许开放 API 直接发布内容。
   *
   * 默认关闭：外部应用写入的内容一律先落草稿走站点审核管道，与「站点导入包统一降级为草稿」
   * 同一条安全约定。开启后仍需应用同时持有 cms:publish scope 与授权行的 canPublish。
   */
  openApiPublishEnabled: false,
} as const;

/** 内置模板下拉的来源标签（本站直选 / 主题内置） */
export const CMS_TEMPLATE_RESOLUTION_SOURCES = ['own', 'inherited', 'global', 'builtin'] as const;

export const CMS_TEMPLATE_RESOLUTION_SOURCE_LABELS: Record<(typeof CMS_TEMPLATE_RESOLUTION_SOURCES)[number], string> = {
  own: '本站',
  inherited: '继承父级',
  global: '主题全局',
  builtin: '内置',
};

/** 主题参数字段类型（后台主题参数面板动态表单） */
export const CMS_THEME_SETTING_FIELD_TYPES = [
  'text',
  'textarea',
  'color',
  'number',
  'switch',
  'select',
  'image',
  'home-sections',
  'model-displays',
] as const;

export const CMS_PUBLISH_TARGET_TYPES = ['content', 'contents', 'channel', 'site', 'theme', 'page'] as const;

export const CMS_PUBLISH_TARGET_TYPE_LABELS: Record<(typeof CMS_PUBLISH_TARGET_TYPES)[number], string> = {
  content: '单内容',
  contents: '批量内容',
  channel: '栏目',
  site: '整站',
  theme: '主题影响重建',
  page: '搭建页面',
};

export const CMS_PUBLISH_ARTIFACT_STATUSES = ['generated', 'deleted', 'failed'] as const;

export const CMS_PUBLISH_ARTIFACT_STATUS_LABELS: Record<(typeof CMS_PUBLISH_ARTIFACT_STATUSES)[number], string> = {
  generated: '已生成',
  deleted: '已删除',
  failed: '失败',
};

/** 发布任务可执行的操作 */
export const CMS_PUBLISH_ACTIONS = ['cancel', 'resume', 'restart', 'rebuild'] as const;

/** 发布中心受权投影只包含统一 CMS 发布任务。 */
export const CMS_PUBLISH_TASK_TYPES = ['cms-publish-build'] as const;

export const CMS_PUBLISHING_TASK_STATUS_FILTERS = [
  'pending',
  'running',
  'success',
  'failed',
  'cancelled',
  'active',
  'terminal',
] as const;

export const CMS_CHANNEL_TYPES = ['list', 'page', 'link'] as const;

export const CMS_CHANNEL_TYPE_LABELS: Record<(typeof CMS_CHANNEL_TYPES)[number], string> = {
  list: '列表栏目',
  page: '单页栏目',
  link: '外链栏目',
};

export const CMS_CONTENT_STATUSES = ['draft', 'pending', 'published', 'offline', 'rejected'] as const;

export const CMS_CONTENT_STATUS_LABELS: Record<(typeof CMS_CONTENT_STATUSES)[number], string> = {
  draft: '草稿',
  pending: '待审核',
  published: '已发布',
  offline: '已下线',
  rejected: '已驳回',
};

/** CMS 内容形态（P2 多形态内容类型） */
export const CMS_CONTENT_TYPES = ['article', 'album', 'media', 'link'] as const;

export const CMS_CONTENT_TYPE_LABELS: Record<(typeof CMS_CONTENT_TYPES)[number], string> = {
  article: '图文',
  album: '图集',
  media: '音视频',
  link: '外链',
};

export const CMS_CONTENT_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_CONTENT_TYPE_LABELS);

/** 正文分页符标记（编辑器插入 <p>[分页]</p>，服务端按此拆分多页） */
export const CMS_PAGE_BREAK_TEXT = '[分页]';

/** CMS 素材类型（P2 素材中心） */
export const CMS_RESOURCE_TYPES = ['image', 'video', 'audio', 'document', 'other'] as const;

export const CMS_RESOURCE_TYPE_LABELS: Record<(typeof CMS_RESOURCE_TYPES)[number], string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  other: '其他',
};

/**
 * 素材句柄 URI 前缀。
 *
 * 内容正文、JSONB 字段与标量列统一以 `cms-res://{id}` 引用素材中心条目，
 * 写入时由服务端把已知素材 URL 归一为句柄，读取/渲染时再解析回真实 URL。
 * 替换素材、迁移存储或改名时保持引用稳定，`cms_resource_refs` 按句柄建立反向索引。
 */
export const CMS_RESOURCE_URI_PREFIX = 'cms-res://';

/** 素材引用方（反向索引 owner_type 取值） */
export const CMS_RESOURCE_OWNER_TYPES = [
  'site',
  'content',
  'contentVersion',
  'channel',
  'friendLink',
  'ad',
  'page',
  'widget',
  'form',
  'release',
  'page_preset_version',
] as const;

export type CmsResourceOwnerType = (typeof CMS_RESOURCE_OWNER_TYPES)[number];

export const CMS_RESOURCE_OWNER_TYPE_LABELS: Record<CmsResourceOwnerType, string> = {
  site: '站点',
  content: '内容',
  contentVersion: '内容版本',
  release: '发布单',
  channel: '栏目',
  friendLink: '友情链接',
  ad: '广告',
  page: '搭建页面',
  page_preset_version: '页面组合版本',
  widget: '页面部件',
  form: '表单',
};

/** CMS 广告事件类型。 */
export const CMS_AD_EVENT_TYPES = ['impression', 'click'] as const;

// ─── Headless 开放 API ────────────────────────────────────────────────────────

/**
 * 开放 API 的 CMS scope。
 *
 * 读写分离且发布单列：`cms:write` 只能落草稿并提交审核，直接发布必须同时持有
 * `cms:publish` 且站点开启开关 —— 与「站点导入包一律降级为草稿」是同一条安全约定，
 * 避免外部应用绕过站点的审核管道。
 */
export const CMS_OPEN_SCOPES = ['cms:read', 'cms:write', 'cms:publish'] as const;

export type CmsOpenScope = (typeof CMS_OPEN_SCOPES)[number];

/** 内容列表允许的排序字段（白名单，fail-closed） */
export const CMS_OPEN_SORT_FIELDS = [
  'publishedAt',
  'createdAt',
  'updatedAt',
  'sort',
  'topWeight',
  'viewCount',
  'likeCount',
  'favoriteCount',
  'id',
] as const;

export type CmsOpenSortField = (typeof CMS_OPEN_SORT_FIELDS)[number];

/** 内容列表允许的 include 展开项 */
export const CMS_OPEN_INCLUDES = ['tags', 'channel', 'relations', 'attachments', 'body', 'extend'] as const;

export type CmsOpenInclude = (typeof CMS_OPEN_INCLUDES)[number];

/** 内容对象允许被 `fields` 裁剪保留的字段（未列出的字段一律不输出） */
export const CMS_OPEN_CONTENT_FIELDS = [
  'id',
  'siteId',
  'channelId',
  'channelCode',
  'modelCode',
  'contentType',
  'title',
  'subTitle',
  'shortTitle',
  'slug',
  'summary',
  'coverImage',
  'coverThumb',
  'author',
  'editor',
  'source',
  'sourceUrl',
  'isOriginal',
  'externalLink',
  'isTop',
  'topWeight',
  'isRecommend',
  'isHot',
  'hasImage',
  'hasVideo',
  'hasAttachment',
  'viewCount',
  'likeCount',
  'favoriteCount',
  'sort',
  'version',
  'seoTitle',
  'seoKeywords',
  'seoDescription',
  'publishedAt',
  'expireAt',
  'createdAt',
  'updatedAt',
  'url',
  // include 展开项
  'body',
  'extend',
  'tags',
  'channel',
  'relations',
  'attachments',
  'mediaData',
] as const;

/** 列表分页上限（cursor 模式同样适用） */
export const CMS_OPEN_PAGE_SIZE_MAX = 100;

export const CMS_OPEN_SYNC_PAGE_SIZE_MAX = 200;

/** 增量同步的变更类型 */
export const CMS_OPEN_SYNC_OPS = ['upsert', 'delete'] as const;

export type CmsOpenSyncOp = (typeof CMS_OPEN_SYNC_OPS)[number];

/** 开放应用可订阅的 CMS 事件 */
export const CMS_OPEN_WEBHOOK_EVENTS = [
  'cms.content.published',
  'cms.content.updated',
  'cms.content.offline',
  'cms.content.recycled',
  'cms.content.deleted',
  'cms.comment.created',
  'cms.form.submitted',
] as const;

export type CmsOpenWebhookEvent = (typeof CMS_OPEN_WEBHOOK_EVENTS)[number];

export const CMS_OPEN_WEBHOOK_EVENT_LABELS: Record<CmsOpenWebhookEvent, string> = {
  'cms.content.published': 'CMS 内容发布',
  'cms.content.updated': 'CMS 内容更新',
  'cms.content.offline': 'CMS 内容下线',
  'cms.content.recycled': 'CMS 内容回收',
  'cms.content.deleted': 'CMS 内容彻底删除',
  'cms.comment.created': 'CMS 评论提交',
  'cms.form.submitted': 'CMS 表单提交',
};

export const CMS_AD_EVENT_TYPE_LABELS: Record<(typeof CMS_AD_EVENT_TYPES)[number], string> = {
  impression: '曝光',
  click: '点击',
};

export const CMS_AD_EVENT_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_AD_EVENT_TYPE_LABELS);

export const CMS_DEVICE_TYPES = ['pc', 'mobile', 'bot'] as const;

export const CMS_DEVICE_TYPE_LABELS: Record<(typeof CMS_DEVICE_TYPES)[number], string> = {
  pc: '桌面端',
  mobile: '移动端',
  bot: '机器人',
};

export const CMS_DEVICE_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_DEVICE_TYPE_LABELS);

export const CMS_PAGE_BLOCK_AUDIENCES = ['always', 'guest', 'member', 'vip'] as const;

export const CMS_PAGE_BLOCK_AUDIENCE_LABELS: Record<(typeof CMS_PAGE_BLOCK_AUDIENCES)[number], string> = {
  always: '所有访客',
  guest: '仅游客',
  member: '仅登录会员',
  vip: '仅有效 VIP 会员',
};

export const CMS_PAGE_BLOCK_AUDIENCE_OPTIONS = createLabelOptionsFromMap(CMS_PAGE_BLOCK_AUDIENCE_LABELS);

/** 可视化页面搭建的区块类型 */
export const CMS_PAGE_BLOCK_TYPE_VALUES = [
  'hero',
  'richtext',
  'image',
  'content-list',
  'columns',
  'widget-ref',
] as const;

export const CMS_PAGE_BLOCK_TYPE_LABELS: Record<(typeof CMS_PAGE_BLOCK_TYPE_VALUES)[number], string> = {
  hero: 'Hero 横幅',
  richtext: '富文本',
  image: '图片',
  'content-list': '内容列表',
  columns: '多列卡片',
  'widget-ref': '页面部件',
};

/** 区块类型选项（区块面板按此顺序展示） */
export const CMS_PAGE_BLOCK_TYPES: { value: (typeof CMS_PAGE_BLOCK_TYPE_VALUES)[number]; label: string }[] =
  CMS_PAGE_BLOCK_TYPE_VALUES.map((value) => ({ value, label: CMS_PAGE_BLOCK_TYPE_LABELS[value] }));

/** CMS 页面部件。 */
export const CMS_WIDGET_TYPES = ['manual-list'] as const;

export const CMS_WIDGET_TYPE_LABELS: Record<(typeof CMS_WIDGET_TYPES)[number], string> = {
  'manual-list': '手工列表',
};

export const CMS_WIDGET_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_WIDGET_TYPE_LABELS);

export const CMS_WIDGET_STATUSES = ['draft', 'published', 'offline'] as const;

export const CMS_WIDGET_HIGH_FANOUT_THRESHOLD = 20;

export const CMS_WIDGET_STATUS_LABELS: Record<(typeof CMS_WIDGET_STATUSES)[number], string> = {
  draft: '草稿',
  published: '已发布',
  offline: '已下线',
};

export const CMS_WIDGET_STATUS_OPTIONS = createLabelOptionsFromMap(CMS_WIDGET_STATUS_LABELS);

export const CMS_WIDGET_SOURCE_TYPES = ['manual', 'content', 'channel'] as const;

export const CMS_WIDGET_LIVE_SOURCE_TYPES = ['content', 'channel'] as const;

export const CMS_WIDGET_SOURCE_TYPE_LABELS: Record<(typeof CMS_WIDGET_SOURCE_TYPES)[number], string> = {
  manual: '手工录入',
  content: 'CMS 内容',
  channel: 'CMS 栏目',
};

export const CMS_WIDGET_SOURCE_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_WIDGET_SOURCE_TYPE_LABELS);

export const CMS_WIDGET_RENDERER_KEYS = ['list-sidebar', 'list-grid', 'list-carousel'] as const;

export const CMS_WIDGET_RENDERER_LABELS: Record<(typeof CMS_WIDGET_RENDERER_KEYS)[number], string> = {
  'list-sidebar': '侧边栏列表',
  'list-grid': '卡片宫格',
  'list-carousel': '轮播展示',
};

export const CMS_WIDGET_RENDERER_OPTIONS = createLabelOptionsFromMap(CMS_WIDGET_RENDERER_LABELS);

export const CMS_WIDGET_REF_OWNER_TYPES = ['page', 'theme_slot'] as const;

export const CMS_WIDGET_SLOT_KEYS = ['home.main', 'home.sidebar', 'detail.related', 'footer'] as const;

export const CMS_HOME_SECTION_SOURCES = ['channel', 'latest', 'recommended', 'hot', 'collection'] as const;
export const CMS_HOME_SECTION_SOURCE_LABELS = {
  channel: '指定栏目',
  latest: '全站最新',
  recommended: '推荐内容',
  hot: '热门内容',
  collection: '内容集合',
};
export const CMS_HOME_SECTION_SOURCE_OPTIONS = createLabelOptionsFromMap(CMS_HOME_SECTION_SOURCE_LABELS);
export const CMS_HOME_SECTION_STYLES = ['feature-list', 'cards', 'compact'] as const;
export const CMS_HOME_SECTION_STYLE_LABELS = {
  'feature-list': '首条图文，其余标题',
  cards: '图文卡片',
  compact: '紧凑标题',
};
export const CMS_HOME_SECTION_STYLE_OPTIONS = createLabelOptionsFromMap(CMS_HOME_SECTION_STYLE_LABELS);
export const CMS_HOME_IMAGE_RATIOS = ['wide', 'square', 'portrait'] as const;
export const CMS_HOME_IMAGE_RATIO_LABELS = { wide: '横图 16:9', square: '方图 1:1', portrait: '竖图 3:4' };
export const CMS_HOME_IMAGE_RATIO_OPTIONS = createLabelOptionsFromMap(CMS_HOME_IMAGE_RATIO_LABELS);
export const CMS_MODEL_DISPLAY_KINDS = ['event', 'person', 'download'] as const;
export const CMS_MODEL_DISPLAY_LABELS = { event: '活动信息卡', person: '人物资料卡', download: '资料下载卡' };
export const CMS_MODEL_DISPLAY_OPTIONS = createLabelOptionsFromMap(CMS_MODEL_DISPLAY_LABELS);

export const CMS_FEEDBACK_STATUSES = ['new', 'processing', 'resolved', 'closed'] as const;
export const CMS_FEEDBACK_STATUS_LABELS = { new: '待处理', processing: '处理中', resolved: '已处理', closed: '已关闭' };
export const CMS_FEEDBACK_STATUS_OPTIONS = createLabelOptionsFromMap(CMS_FEEDBACK_STATUS_LABELS);
export const CMS_EDITORIAL_TASK_STATUSES = [
  'open',
  'in_progress',
  'edit_done',
  'online',
  'observing',
  'verified',
  'cancelled',
] as const;
export const CMS_EDITORIAL_TASK_STATUS_LABELS = {
  open: '待开始',
  in_progress: '进行中',
  edit_done: '编辑完成待上线',
  online: '已上线',
  observing: '效果观察中',
  verified: '已验证',
  cancelled: '已取消',
};
export const CMS_EDITORIAL_TASK_STATUS_OPTIONS = createLabelOptionsFromMap(CMS_EDITORIAL_TASK_STATUS_LABELS);
export const CMS_EDITORIAL_TASK_SOURCES = ['manual', 'search', 'submission', 'review'] as const;
export const CMS_EDITORIAL_TASK_SOURCE_LABELS = {
  manual: '手工事项',
  search: '无结果搜索',
  submission: '表单来信',
  review: '内容复核',
};
export const CMS_WORKSPACE_QUEUES = [
  'mine',
  'review',
  'overdue',
  'notes',
  'unpublished',
  'feedback',
  'tasks',
  'reviews',
] as const;
export const CMS_WORKSPACE_QUEUE_LABELS = {
  mine: '我的稿件',
  review: '待审核',
  overdue: '逾期稿件',
  notes: '未解决批注',
  unpublished: '待发布修改',
  feedback: '待办理反馈',
  tasks: '编辑事项',
  reviews: '内容复核',
};
export const CMS_WORKSPACE_QUEUE_OPTIONS = createLabelOptionsFromMap(CMS_WORKSPACE_QUEUE_LABELS);
export const CMS_ATTRIBUTION_EVENT_NAMES = {
  entry: 'cms.entry',
  read: 'cms.read',
  topicClick: 'cms.topic_click',
  download: 'cms.download',
  formComplete: 'cms.form_complete',
  voteComplete: 'cms.vote_complete',
} as const;
export const CMS_ATTRIBUTION_EVENTS = [
  CMS_ATTRIBUTION_EVENT_NAMES.entry,
  CMS_ATTRIBUTION_EVENT_NAMES.read,
  CMS_ATTRIBUTION_EVENT_NAMES.topicClick,
  CMS_ATTRIBUTION_EVENT_NAMES.download,
  CMS_ATTRIBUTION_EVENT_NAMES.formComplete,
  CMS_ATTRIBUTION_EVENT_NAMES.voteComplete,
] as const;
export const CMS_ATTRIBUTION_EVENT_LABELS = {
  'cms.entry': '页面入口',
  'cms.read': '内容阅读',
  'cms.topic_click': '专题按钮',
  'cms.download': '资料下载',
  'cms.form_complete': '表单完成',
  'cms.vote_complete': '投票完成',
};
export const CMS_ATTRIBUTION_EVENT_OPTIONS = createLabelOptionsFromMap(CMS_ATTRIBUTION_EVENT_LABELS);

/** CMS 会员订阅对象类型。 */
export const CMS_SUBSCRIPTION_SUBJECT_TYPES = ['site', 'channel', 'author'] as const;

export const CMS_SUBSCRIPTION_SUBJECT_TYPE_LABELS: Record<(typeof CMS_SUBSCRIPTION_SUBJECT_TYPES)[number], string> = {
  site: '站点',
  channel: '栏目',
  author: '作者',
};

export const CMS_SUBSCRIPTION_SUBJECT_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_SUBSCRIPTION_SUBJECT_TYPE_LABELS);

/** 统一互动问卷模型。 */
export const CMS_INTERACTION_KINDS = ['survey', 'poll'] as const;

export const CMS_INTERACTION_STATUSES = ['draft', 'published', 'closed'] as const;

export const CMS_INTERACTION_QUESTION_TYPES = [
  'single',
  'multiple',
  'text',
  'rating',
  'nps',
  'matrix',
  'date',
  'number',
] as const;

export const CMS_INTERACTION_PARTICIPANT_SCOPES = ['anonymous', 'member'] as const;

export const CMS_INTERACTION_REPEAT_POLICIES = ['once_per_member', 'once_per_ip', 'multiple'] as const;

export const CMS_INTERACTION_RESULT_VISIBILITIES = ['always', 'after_submit', 'after_close', 'hidden'] as const;

export const CMS_INTERACTION_CAPTCHA_POLICIES = ['inherit', 'none', 'math', 'turnstile'] as const;

/** 互动问卷生效的验证码方式（inherit 已按站点策略解析） */
export const CMS_INTERACTION_RESOLVED_CAPTCHA_PROVIDERS = ['none', 'math', 'turnstile'] as const;

export const CMS_INTERACTION_KIND_LABELS: Record<(typeof CMS_INTERACTION_KINDS)[number], string> = {
  survey: '问卷',
  poll: '投票',
};

export const CMS_INTERACTION_KIND_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_KIND_LABELS);

export const CMS_INTERACTION_STATUS_LABELS: Record<(typeof CMS_INTERACTION_STATUSES)[number], string> = {
  draft: '草稿',
  published: '进行中',
  closed: '已关闭',
};

export const CMS_INTERACTION_STATUS_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_STATUS_LABELS);

export const CMS_INTERACTION_QUESTION_TYPE_LABELS: Record<(typeof CMS_INTERACTION_QUESTION_TYPES)[number], string> = {
  single: '单选',
  multiple: '多选',
  text: '文本',
  rating: '评分',
  nps: 'NPS',
  matrix: '矩阵',
  date: '日期',
  number: '数字',
};

export const CMS_INTERACTION_QUESTION_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_QUESTION_TYPE_LABELS);
/** 需要配置候选选项的题型（矩阵的选项即为列） */
export const CMS_INTERACTION_CHOICE_QUESTION_TYPES = ['single', 'multiple', 'matrix'] as const;

/** 「其他」选项的哨兵值；实际提交为 `__other__:自由文本` */
export const CMS_INTERACTION_OTHER_VALUE = '__other__';

export const CMS_INTERACTION_OTHER_PREFIX = `${CMS_INTERACTION_OTHER_VALUE}:`;

/** 矩阵题答案的行列分隔符：`rowId::optionValue` */
export const CMS_INTERACTION_MATRIX_SEPARATOR = '::';

/** NPS 固定 0-10 分 */
export const CMS_INTERACTION_NPS_MAX = 10;

export const CMS_INTERACTION_RATING_MAX_LIMIT = 10;

/** 条件显示比较符 */
export const CMS_INTERACTION_CONDITION_OPS = ['any', 'none'] as const;

export const CMS_INTERACTION_CONDITION_OP_LABELS: Record<(typeof CMS_INTERACTION_CONDITION_OPS)[number], string> = {
  any: '选中其中任一项时显示',
  none: '均未选中时显示',
};

export const CMS_INTERACTION_CONDITION_OP_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_CONDITION_OP_LABELS);

export const CMS_INTERACTION_PARTICIPANT_SCOPE_LABELS: Record<
  (typeof CMS_INTERACTION_PARTICIPANT_SCOPES)[number],
  string
> = {
  anonymous: '游客与会员',
  member: '仅会员',
};

export const CMS_INTERACTION_PARTICIPANT_SCOPE_OPTIONS = createLabelOptionsFromMap(
  CMS_INTERACTION_PARTICIPANT_SCOPE_LABELS,
);

export const CMS_INTERACTION_REPEAT_POLICY_LABELS: Record<(typeof CMS_INTERACTION_REPEAT_POLICIES)[number], string> = {
  once_per_member: '每位会员一次',
  once_per_ip: '每个 IP 一次',
  multiple: '允许多次',
};

export const CMS_INTERACTION_REPEAT_POLICY_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_REPEAT_POLICY_LABELS);
export const CMS_INTERACTION_RESULT_VISIBILITY_LABELS: Record<
  (typeof CMS_INTERACTION_RESULT_VISIBILITIES)[number],
  string
> = {
  always: '始终可见',
  after_submit: '提交后可见',
  after_close: '关闭后可见',
  hidden: '不公开',
};

export const CMS_INTERACTION_RESULT_VISIBILITY_OPTIONS = createLabelOptionsFromMap(
  CMS_INTERACTION_RESULT_VISIBILITY_LABELS,
);

export const CMS_INTERACTION_CAPTCHA_POLICY_LABELS: Record<(typeof CMS_INTERACTION_CAPTCHA_POLICIES)[number], string> =
  {
    inherit: '继承站点',
    none: '不启用',
    math: '数学验证码',
    turnstile: 'Cloudflare Turnstile',
  };

export const CMS_INTERACTION_CAPTCHA_POLICY_OPTIONS = createLabelOptionsFromMap(CMS_INTERACTION_CAPTCHA_POLICY_LABELS);

/** 正文互动嵌入标记：[互动:code]。 */
export const CMS_INTERACTION_MARKER_PREFIX = '[互动:';

/** CMS 会员互动积分规则（earn 记账 bizType='cms_interaction'） */
export const CMS_INTERACTION_POINTS = {
  /** 阅读内容（每内容仅一次，30 天窗口） */
  view: 1,
  /** 点赞内容（每内容仅一次） */
  like: 1,
  /** 收藏内容（每内容仅一次） */
  favorite: 2,
  /** 首次有效订阅（同一标准化对象永久仅一次） */
  subscribe: 2,
  /** 投稿发布（每内容仅一次） */
  contribution: 10,
} as const;

/** CMS 互动积分每日上限（防刷；按动作独立计） */
export const CMS_INTERACTION_DAILY_LIMITS = {
  view: 10,
  like: 5,
  favorite: 5,
  subscribe: 5,
} as const;

/** CMS 内容操作日志动作（内容级时间线） */
export const CMS_CONTENT_OP_ACTIONS = [
  'created',
  'updated',
  'submitted',
  'approved',
  'published',
  'rejected',
  'offlined',
  'recycled',
  'restored',
  'rolled_back',
  'archived',
  'unarchived',
  'moved',
  'locked',
  'unlocked',
] as const;

export const CMS_CONTENT_OP_ACTION_LABELS: Record<(typeof CMS_CONTENT_OP_ACTIONS)[number], string> = {
  created: '创建',
  updated: '更新',
  submitted: '提交审核',
  approved: '批准修订',
  published: '发布',
  rejected: '驳回',
  offlined: '下线',
  recycled: '移入回收站',
  restored: '恢复',
  rolled_back: '版本回滚',
  archived: '归档',
  unarchived: '取消归档',
  moved: '移动栏目',
  locked: '持久锁定',
  unlocked: '解除锁定',
};

export const CMS_FIELD_TYPES = [
  'text',
  'textarea',
  'richtext',
  'number',
  'date',
  'datetime',
  'image',
  'file',
  'select',
  'radio',
  'checkbox',
  'switch',
  'reference',
  'references',
  'object',
  'array',
  'blocks',
] as const;
export const CMS_COMPONENT_FIELD_TYPES = CMS_FIELD_TYPES;
export const CMS_MODEL_MAX_DEPTH = 6;
export const CMS_MODEL_MAX_FIELDS = 500;

export const CMS_FIELD_TYPE_LABELS: Record<(typeof CMS_FIELD_TYPES)[number], string> = {
  text: '单行文本',
  textarea: '多行文本',
  richtext: '富文本',
  number: '数字',
  date: '日期',
  datetime: '日期时间',
  image: '图片',
  file: '附件',
  select: '下拉选择',
  radio: '单选',
  checkbox: '多选',
  switch: '开关',
  reference: '内容引用',
  references: '多内容引用',
  object: '字段组',
  array: '重复组件',
  blocks: '动态区块',
};
export const CMS_FIELD_TYPE_OPTIONS = createLabelOptionsFromMap(CMS_FIELD_TYPE_LABELS);
export const CMS_FIELD_OPTION_SOURCE_OPTIONS = createLabelOptionsFromMap({
  manual: '手工选项',
  dict: '系统字典',
} as const);

/** CMS 前台预览路径前缀（无域名绑定时通过 /__cms/{siteCode}/... 访问站点） */
export const CMS_PREVIEW_PREFIX = '/__cms';
export const CMS_RELEASE_SOURCES = ['manual', 'content', 'configuration'] as const;
export const CMS_PREVIEW_MODES = ['working', 'candidate', 'online'] as const;
export const CMS_RELEASE_CHECK_KINDS = ['release', 'quality', 'dependency', 'unique'] as const;
export const CMS_RELEASE_CHECK_OBJECT_KINDS = [
  'release',
  'site',
  'content',
  'channel',
  'page',
  'widget',
  'resource',
  'model',
  'tag',
] as const;
export const CMS_RELEASE_CHECK_ACTIONS = ['edit', 'select-approved', 'review', 'rebuild', 'recreate'] as const;
export const CMS_RELEASE_CHECK_ACTION_LABELS = {
  edit: '编辑后重新准备',
  'select-approved': '选择已批准依赖',
  review: '完成审核后重新检查',
  rebuild: '构建候选部署',
  recreate: '重新准备发布单',
};
export const CMS_PREVIEW_MODE_LABELS = {
  working: '已保存工作稿',
  candidate: '本次候选部署',
  online: '当前线上版本',
} as const;
export const CMS_RELEASE_CHANGE_KINDS = [
  'content',
  'site',
  'channel',
  'page',
  'widget',
  'resource',
  'navigation',
] as const;
export const CMS_RELEASE_CHANGE_LABELS = {
  content: '内容',
  site: '站点',
  channel: '栏目',
  page: '页面',
  widget: '部件',
  resource: '素材',
  navigation: '配置关联',
} as const;
export const CMS_RELEASE_CHANGE_OPERATIONS = { create: '新增', update: '修改', remove: '移除' } as const;

/**
 * 搭建页站内路径（不含前导斜杠）：设了自定义 path 用它，否则回落 `p/{slug}/`。
 *
 * 放在 shared 是因为「URL 生成 / 静态产物路径 / 后台预览链接」三处必须完全一致，
 * 前后端各写一份迟早分叉，表现为后台预览 404。
 */
export function cmsCustomPagePath(page: { slug: string; path?: string | null }): string {
  const custom = page.path?.trim();
  if (!custom) return `p/${page.slug}/`;
  return custom.endsWith('.html') ? custom : `${custom}/`;
}

// ─── CMS 采集中心 ─────────────────────────────────────────────────────────────
export const CMS_COLLECT_ITEM_STATUSES = ['success', 'skipped', 'failed'] as const;

export const CMS_COLLECT_ITEM_STATUS_LABELS: Record<(typeof CMS_COLLECT_ITEM_STATUSES)[number], string> = {
  success: '成功',
  skipped: '跳过',
  failed: '失败',
};

// ─── CMS P2 ───────────────────────────────────────────────────────────────────
export const CMS_COMMENT_STATUSES = ['pending', 'approved', 'rejected'] as const;

export const CMS_COMMENT_SOURCES = ['member', 'guest'] as const;

export const CMS_COMMENT_STATUS_LABELS: Record<(typeof CMS_COMMENT_STATUSES)[number], string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已拒绝',
};

export const CMS_PUSH_ENGINES = ['baidu', 'indexnow'] as const;

export const CMS_PUSH_ENGINE_LABELS: Record<(typeof CMS_PUSH_ENGINES)[number], string> = {
  baidu: '百度普通收录',
  indexnow: 'IndexNow（Bing 等）',
};

export const CMS_FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'select',
  'radio',
  'email',
  'mobile',
  'url',
  'number',
] as const;

export const CMS_FORM_FIELD_TYPE_LABELS: Record<(typeof CMS_FORM_FIELD_TYPES)[number], string> = {
  text: '单行文本',
  textarea: '多行文本',
  select: '下拉选择',
  radio: '单选',
  email: '邮箱',
  mobile: '手机号',
  url: '网址',
  number: '数字',
};

export const CMS_FORM_CAPTCHA_PROVIDERS = ['inherit', 'none', 'math', 'turnstile'] as const;

export const CMS_FORM_CAPTCHA_PROVIDER_LABELS: Record<(typeof CMS_FORM_CAPTCHA_PROVIDERS)[number], string> = {
  inherit: '继承站点策略',
  none: '不启用',
  math: '算术验证码',
  turnstile: 'Cloudflare Turnstile',
};

export const CMS_SEARCH_WORD_TYPES = ['extension', 'stop'] as const;

export const CMS_SEARCH_DICTIONARY_WORD_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}_+.#-]{0,49}$/u;

export const CMS_SEARCH_WORD_TYPE_LABELS: Record<(typeof CMS_SEARCH_WORD_TYPES)[number], string> = {
  extension: '扩展词',
  stop: '停用词',
};

export const CMS_TWITTER_CARDS = ['summary_large_image', 'summary'] as const;

export const CMS_TWITTER_CARD_LABELS: Record<(typeof CMS_TWITTER_CARDS)[number], string> = {
  summary_large_image: '大图摘要',
  summary: '标准摘要',
};

/** CMS v2 telemetry: server success events cannot be submitted by browsers. */
export const CMS_TELEMETRY_ENVIRONMENTS = ['live', 'preview', 'internal-test'] as const;
export const CMS_TELEMETRY_CLIENT_EVENTS = [
  'cms.page_view',
  'cms.engagement',
  'cms.read',
  'cms.search',
  'cms.search_click',
  'cms.component_impression',
  'cms.component_click',
  'cms.media_start',
  'cms.media_progress',
  'cms.media_error',
  'cms.download_click',
  'cms.form_start',
  'cms.form_error',
] as const;
export const CMS_TELEMETRY_SERVER_EVENTS = [
  'cms.form_complete',
  'cms.vote_complete',
  'cms.comment_complete',
  'cms.follow_complete',
  'cms.download_delivered',
] as const;

export const CMS_TELEMETRY_ATTRIBUTION_STATUSES = ['matched', 'unmatched', 'missing_context'] as const;
export type CmsTelemetryAttributionStatus = (typeof CMS_TELEMETRY_ATTRIBUTION_STATUSES)[number];
export const CMS_TELEMETRY_DELIVERY_STATUSES = ['pending', 'retrying', 'processing', 'failed', 'delivered'] as const;
export const CMS_TELEMETRY_DELIVERY_STATUS_LABELS = {
  pending: '待投递',
  retrying: '等待重试',
  processing: '投递中',
  failed: '自动重试已停止',
  delivered: '已入库',
} as const;

export const CMS_EDITORIAL_GOAL_METRICS = ['no_result_rate', 'read_rate', 'conversion_rate', 'manual'] as const;
export const CMS_EDITORIAL_GOAL_METRIC_LABELS = {
  no_result_rate: '无结果率',
  read_rate: '有效阅读率',
  conversion_rate: '访客转化率',
  manual: '人工核验',
} as const;
export const CMS_EDITORIAL_OBSERVATION_OUTCOMES = [
  'pending',
  'incomplete_coverage',
  'insufficient_sample',
  'interrupted',
  'not_improved',
  'improved',
  'manual_review',
] as const;
export const CMS_EDITORIAL_OBSERVATION_LABELS = {
  pending: '观察窗口尚未结束',
  incomplete_coverage: '采集覆盖不足',
  insufficient_sample: '样本不足',
  interrupted: '解决修订已被替换或撤下',
  not_improved: '尚未达到改善目标',
  improved: '指标达到改善目标',
  manual_review: '需人工核验',
} as const;

export const CMS_CONTENT_REVIEW_ISSUE_KINDS = [
  'review_due',
  'validity_expired',
  'validity_expiring',
  'asset_revoked',
  'asset_expired',
  'asset_expiring',
  'broken_link',
] as const;
export const CMS_CONTENT_REVIEW_ISSUE_LABELS = {
  review_due: '复核到期',
  validity_expired: '资料已失效',
  validity_expiring: '资料即将失效',
  asset_revoked: '素材已撤权',
  asset_expired: '素材授权已到期',
  asset_expiring: '素材授权临近到期',
  broken_link: '失效链接',
} as const;

export const CMS_EDITORIAL_TASK_HISTORY_ACTION_LABELS: Record<string, string> = {
  baseline: '建立追踪基准',
  created: '创建事项',
  updated: '更新事项',
  edit_completed: '完成编辑',
  activated: '实际发布上线',
  observing: '开始观察',
  observation: '更新观察证据',
  verified: '确认复盘验证',
  reopened: '开启新一轮',
  cancelled: '取消处理',
  interrupted: '观察中断',
  review_confirmed: '确认定期复核',
};
export const CMS_PREVIEW_EDIT_TARGET_KINDS = ['page', 'site', 'widget', 'content', 'channel'] as const;

export const CMS_DEPLOYMENT_STORAGE_STATES = ['available', 'purging', 'purged'] as const;
export const CMS_DEPLOYMENT_STORAGE_LABELS = { available: '已保留', purging: '回收中', purged: '已回收' };

export const CMS_PAGE_IMAGE_RATIOS = ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const;
export const CMS_PAGE_IMAGE_RATIO_LABELS = {
  auto: '原图比例',
  '21:9': '21:9 宽幅',
  '16:9': '16:9 横幅',
  '4:3': '4:3 横图',
  '1:1': '1:1 方图',
  '3:4': '3:4 竖图',
  '9:16': '9:16 竖幅',
};
export const CMS_PAGE_IMAGE_RATIO_OPTIONS = createLabelOptionsFromMap(CMS_PAGE_IMAGE_RATIO_LABELS);

export const CMS_CONFIGURATION_OBJECT_KINDS = ['site', 'page', 'widget'] as const;
export const CMS_CONFIGURATION_STATES = ['saved', 'pending', 'online'] as const;
export const CMS_CONFIGURATION_STATE_LABELS = { saved: '已保存未上线', pending: '待发布', online: '已上线' };

/** 组合参数只能映射到以下平面 props 字段，禁止任意对象路径。 */
export const CMS_PAGE_PRESET_FIELD_VALUES = [
  'title',
  'subtitle',
  'buttonText',
  'buttonUrl',
  'channelCode',
  'count',
  'image',
  'src',
  'mobileImage',
  'imageAlt',
  'linkUrl',
  'linkLabel',
] as const;
export type CmsPagePresetField = (typeof CMS_PAGE_PRESET_FIELD_VALUES)[number];
export const CMS_PAGE_PRESET_FIELDS: readonly {
  value: CmsPagePresetField;
  label: string;
  kind: 'text' | 'number' | 'image' | 'link' | 'channel';
  blockTypes: readonly (typeof CMS_PAGE_BLOCK_TYPE_VALUES)[number][];
}[] = [
  { value: 'title', label: '标题', kind: 'text', blockTypes: ['hero', 'content-list'] },
  { value: 'subtitle', label: '副标题', kind: 'text', blockTypes: ['hero'] },
  { value: 'buttonText', label: '按钮文字', kind: 'text', blockTypes: ['hero'] },
  { value: 'buttonUrl', label: '按钮链接', kind: 'link', blockTypes: ['hero'] },
  { value: 'channelCode', label: '栏目', kind: 'channel', blockTypes: ['content-list'] },
  { value: 'count', label: '内容数量', kind: 'number', blockTypes: ['content-list'] },
  { value: 'image', label: '背景图', kind: 'image', blockTypes: ['hero'] },
  { value: 'src', label: '图片', kind: 'image', blockTypes: ['image'] },
  { value: 'mobileImage', label: '移动端图片', kind: 'image', blockTypes: ['hero', 'image'] },
  { value: 'imageAlt', label: '图片说明', kind: 'text', blockTypes: ['hero', 'image'] },
  { value: 'linkUrl', label: '图片链接', kind: 'link', blockTypes: ['image'] },
  { value: 'linkLabel', label: '链接说明', kind: 'text', blockTypes: ['image'] },
];

export const CMS_DELIVERY_STATUSES = [
  'activated',
  'cache_refreshing',
  'checking',
  'passed',
  'unverified',
  'failed',
  'superseded',
] as const;
export const CMS_DELIVERY_CAUSES = [
  'activate',
  'rollback',
  'withdraw',
  'restore',
  'rights',
  'expiry',
  'manual',
] as const;
export const CMS_DELIVERY_OBSERVATION_STATUSES = ['passed', 'unverified', 'failed'] as const;
export const CMS_DELIVERY_PURGE_STATUSES = ['pending', 'not_configured', 'accepted', 'failed'] as const;
export const CMS_DELIVERY_STATUS_LABELS = {
  activated: '已激活，等待交付',
  cache_refreshing: '缓存刷新中',
  checking: '正在检测页面',
  passed: '交付检测通过',
  unverified: '尚未完整验证',
  failed: '交付异常',
  superseded: '已被新版本替代',
} as const;
export const CMS_DELIVERY_CAUSE_LABELS = {
  activate: '发布激活',
  rollback: '版本回滚',
  withdraw: '内容撤下',
  restore: '恢复可见',
  rights: '素材授权变更',
  expiry: '有效期到期',
  manual: '主动检测',
} as const;
export const CMS_DELIVERY_PURGE_LABELS = {
  pending: '等待刷新',
  not_configured: '未配置刷新服务',
  accepted: '已接受刷新请求',
  failed: '刷新请求失败',
} as const;
