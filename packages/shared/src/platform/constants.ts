import { createLabelOptions, createLabelOptionsFromMap } from '../core/enum-options';
import type { FileObjectAcl } from './types';

export const API_ACCESS_ACCESSOR_TYPES = [
  'admin_user',
  'member_user',
  'open_application',
  'device_client',
  'anonymous',
] as const;
export type ApiAccessAccessorType = (typeof API_ACCESS_ACCESSOR_TYPES)[number];
export const API_ACCESS_ACCESSOR_TYPE_LABELS: Record<ApiAccessAccessorType, string> = {
  admin_user: '管理端用户',
  member_user: '会员端用户',
  open_application: '开放平台应用',
  device_client: '设备客户端',
  anonymous: '未登录访问',
};
export const API_ACCESS_ACCESSOR_TYPE_OPTIONS = createLabelOptions(
  API_ACCESS_ACCESSOR_TYPES,
  API_ACCESS_ACCESSOR_TYPE_LABELS,
);
export const API_ACCESS_CREDENTIAL_TYPES = [
  'admin_session',
  'admin_api_token',
  'member_session',
  'open_oauth',
  'open_signature',
  'device_signature',
  'none',
] as const;
export type ApiAccessCredentialType = (typeof API_ACCESS_CREDENTIAL_TYPES)[number];
export const API_ACCESS_CREDENTIAL_LABELS: Record<ApiAccessCredentialType, string> = {
  admin_session: '管理端登录态',
  admin_api_token: '管理端 API Token',
  member_session: '会员端登录态',
  open_oauth: '开放平台 OAuth2',
  open_signature: '开放平台应用签名',
  device_signature: '设备签名',
  none: '未使用凭证',
};
export const API_ACCESS_CREDENTIAL_OPTIONS = createLabelOptions(
  API_ACCESS_CREDENTIAL_TYPES,
  API_ACCESS_CREDENTIAL_LABELS,
);

// ─── WebSocket ────────────────────────────────────────────────────────────────

/**
 * WebSocket 鉴权子协议名。浏览器 WebSocket 无法自定义请求头，access token 经
 * `Sec-WebSocket-Protocol: zenith-auth, <token>` 头传递（服务端只回显 zenith-auth），
 * 禁止将令牌放进 URL 查询串，避免落入代理 / 访问日志。
 */
export const WS_AUTH_SUBPROTOCOL = 'zenith-auth';

/** 消息采样分别限额，避免高频心跳或业务洪流挤掉其他诊断数据。 */
export const WS_BUSINESS_MESSAGE_SAMPLE_LIMIT = 200;
export const WS_CONTROL_MESSAGE_SAMPLE_LIMIT = 100;
export const WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT = 100;

export const WS_CONTROL_MESSAGE_TYPES = ['ping', 'pong'] as const;
export const WS_MESSAGE_STREAM_SCOPES = ['business', 'exceptions', 'heartbeats', 'all'] as const;
export type WsMessageStreamScope = (typeof WS_MESSAGE_STREAM_SCOPES)[number];
export const WS_MESSAGE_STREAM_SCOPE_LABELS: Record<WsMessageStreamScope, string> = {
  business: '业务消息',
  exceptions: '异常',
  heartbeats: '心跳',
  all: '全部',
};

/** 构造浏览器 WebSocket 构造函数的 protocols 参数 */
export function wsAuthProtocols(accessToken: string): string[] {
  return [WS_AUTH_SUBPROTOCOL, accessToken];
}

export const FILE_STORAGE_PROVIDERS = ['local', 'oss', 's3', 'cos', 'obs', 'kodo', 'bos', 'azure', 'sftp'] as const;

export const FILE_OBJECT_ACLS = ['default', 'private', 'public-read', 'public-read-write'] as const;

export const FILE_OBJECT_ACL_LABELS: Record<FileObjectAcl, string> = {
  default: '继承 Bucket',
  private: '私有',
  'public-read': '公共读',
  'public-read-write': '公共读写',
};

export const FILE_OBJECT_ACL_OPTIONS: Array<{ value: FileObjectAcl; label: string }> = createLabelOptions(
  FILE_OBJECT_ACLS,
  FILE_OBJECT_ACL_LABELS,
);

/**
 * 各 provider 支持的对象级读写权限（canned ACL）；default = 继承 Bucket（上传时不发送 ACL 参数）。
 * COS 对象级 ACL 无 public-read-write；BOS 对象级 ACL 仅 private / public-read。
 * 未列出的 provider（local/kodo/azure/sftp）不支持对象级 ACL。
 */
export const FILE_OBJECT_ACL_SUPPORT: Partial<
  Record<(typeof FILE_STORAGE_PROVIDERS)[number], readonly (typeof FILE_OBJECT_ACLS)[number][]>
> = {
  oss: ['default', 'private', 'public-read', 'public-read-write'],
  s3: ['default', 'private', 'public-read', 'public-read-write'],
  cos: ['default', 'private', 'public-read'],
  obs: ['default', 'private', 'public-read', 'public-read-write'],
  bos: ['default', 'private', 'public-read'],
};

/** 文件上传方式：server-proxy=服务端中转；browser-direct=浏览器直传云存储 */
export const FILE_UPLOAD_MODES = ['server-proxy', 'browser-direct'] as const;
export type FileUploadMode = (typeof FILE_UPLOAD_MODES)[number];

export const FILE_UPLOAD_DUPLICATE_POLICIES = ['keep', 'skip'] as const;
export type FileUploadDuplicatePolicy = (typeof FILE_UPLOAD_DUPLICATE_POLICIES)[number];
export const FILE_UPLOAD_DUPLICATE_POLICY_LABELS: Record<FileUploadDuplicatePolicy, string> = {
  keep: '保留两份',
  skip: '跳过重复文件',
};
export const FILE_UPLOAD_DUPLICATE_POLICY_OPTIONS = createLabelOptions(
  FILE_UPLOAD_DUPLICATE_POLICIES,
  FILE_UPLOAD_DUPLICATE_POLICY_LABELS,
);

/** 各云对象存储支持的浏览器直传凭证；本地磁盘与 SFTP 只能走服务端中转 */
export const FILE_DIRECT_UPLOAD_SUPPORT: Partial<
  Record<(typeof FILE_STORAGE_PROVIDERS)[number], 'presigned-put' | 'sas' | 'upload-token'>
> = {
  oss: 'presigned-put',
  s3: 'presigned-put',
  cos: 'presigned-put',
  obs: 'presigned-put',
  kodo: 'upload-token',
  bos: 'presigned-put',
  azure: 'sas',
};

/** 浏览器发送的非 safelisted 请求头，以及确认分片时必须读取的响应头。 */
export const FILE_UPLOAD_CORS_REQUIREMENTS = {
  oss: { requestHeaders: [], exposeHeaders: ['ETag'] },
  s3: { requestHeaders: [], exposeHeaders: ['ETag'] },
  cos: { requestHeaders: [], exposeHeaders: ['ETag'] },
  obs: { requestHeaders: [], exposeHeaders: ['ETag'] },
  bos: { requestHeaders: [], exposeHeaders: ['ETag'] },
  kodo: { requestHeaders: ['Authorization', 'Content-Type', 'Content-MD5'], exposeHeaders: [] },
  azure: { requestHeaders: ['x-ms-version'], exposeHeaders: [] },
} as const;

/**
 * 文件下载方式。公开直链必须显式声明公共性来源：
 * - public-object：对象 ACL 为公共读；
 * - public-bucket：Bucket ACL 为公共读，对象继承；
 * - public-domain：自定义域名 / CDN 公开，Bucket 可保持私有。
 */
export const FILE_ACCESS_STRATEGIES = [
  'proxy',
  'presigned',
  'public-object',
  'public-bucket',
  'public-domain',
] as const;
export type FileAccessStrategy = (typeof FILE_ACCESS_STRATEGIES)[number];

/** 直链解析结果（对外 API 的 `strategy` 字段），与配置里的 accessStrategy 区分 */
export const FILE_URL_RESULT_STRATEGIES = ['proxy', 'public', 'presigned'] as const;
export type FileUrlResultStrategy = (typeof FILE_URL_RESULT_STRATEGIES)[number];

/** Bucket / Container 级读写权限（云端实时状态，可由配置页探测和设置） */
export const FILE_BUCKET_ACLS = ['private', 'public-read', 'public-read-write'] as const;
export type FileBucketAcl = (typeof FILE_BUCKET_ACLS)[number];

export const AZURE_CONTAINER_ACCESS_LEVELS = ['private', 'blob', 'container'] as const;
export type AzureContainerAccessLevel = (typeof AZURE_CONTAINER_ACCESS_LEVELS)[number];

export const AZURE_CONTAINER_ACCESS_LABELS: Record<AzureContainerAccessLevel, string> = {
  private: '私有',
  blob: '仅 Blob 公开读',
  container: '容器及 Blob 公开读',
};

export const AZURE_CONTAINER_ACCESS_OPTIONS = createLabelOptions(
  AZURE_CONTAINER_ACCESS_LEVELS,
  AZURE_CONTAINER_ACCESS_LABELS,
);

/** 各 provider 的 Bucket 权限探测 / 设置能力；未列出的 provider 不支持云端实时管理 */
export const FILE_BUCKET_ACCESS_SUPPORT: Partial<
  Record<
    (typeof FILE_STORAGE_PROVIDERS)[number],
    { probe: boolean; aclOptions: readonly FileBucketAcl[]; setBlockPublicAccess: boolean }
  >
> = {
  oss: { probe: true, aclOptions: FILE_BUCKET_ACLS, setBlockPublicAccess: true },
  s3: { probe: true, aclOptions: FILE_BUCKET_ACLS, setBlockPublicAccess: true },
  cos: { probe: true, aclOptions: FILE_BUCKET_ACLS, setBlockPublicAccess: false },
  obs: { probe: true, aclOptions: FILE_BUCKET_ACLS, setBlockPublicAccess: true },
  bos: { probe: true, aclOptions: FILE_BUCKET_ACLS, setBlockPublicAccess: false },
  azure: { probe: true, aclOptions: ['private', 'public-read'], setBlockPublicAccess: false },
  kodo: { probe: true, aclOptions: ['private', 'public-read'], setBlockPublicAccess: false },
};

/**
 * 托管文件可见性：public=持有文件 ID 即可经 `fileContract.content` 读取；
 * restricted=仅归属模块（企业网盘等）经自身鉴权接口读取，通用内容接口一律 404。
 */
export const FILE_VISIBILITIES = ['public', 'restricted'] as const;

export const FILE_VISIBILITY_LABELS: Record<(typeof FILE_VISIBILITIES)[number], string> = {
  public: '公开读取',
  restricted: '受控读取',
};

export const FILE_VISIBILITY_OPTIONS: Array<{ value: (typeof FILE_VISIBILITIES)[number]; label: string }> =
  createLabelOptions(FILE_VISIBILITIES, FILE_VISIBILITY_LABELS);

/** 存储浏览数据源：all=真实存储文件；registered=文件列表已收录；unregistered=仅未收录文件 */
export const STORAGE_BROWSE_MODES = ['all', 'registered', 'unregistered'] as const;
export type StorageBrowseMode = (typeof STORAGE_BROWSE_MODES)[number];

export const STORAGE_BROWSE_MODE_LABELS: Record<StorageBrowseMode, string> = {
  all: '全部文件',
  registered: '仅已收录',
  unregistered: '仅未收录',
};

export const STORAGE_BROWSE_MODE_OPTIONS: Array<{ value: StorageBrowseMode; label: string }> = createLabelOptions(
  STORAGE_BROWSE_MODES,
  STORAGE_BROWSE_MODE_LABELS,
);

/** 文件列表按 MIME 大类筛选 */
export const FILE_TYPE_FILTERS = ['image', 'video', 'audio', 'document'] as const;
export type FileTypeFilter = (typeof FILE_TYPE_FILTERS)[number];

export const FILE_TYPE_FILTER_LABELS: Record<FileTypeFilter, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
};

export const FILE_TYPE_FILTER_OPTIONS: Array<{ value: FileTypeFilter; label: string }> = createLabelOptions(
  FILE_TYPE_FILTERS,
  FILE_TYPE_FILTER_LABELS,
);

/** 文件访问直链用途：download 时云直链附带 attachment disposition */
export const FILE_ACCESS_PURPOSES = ['preview', 'download'] as const;
export type FileAccessPurpose = (typeof FILE_ACCESS_PURPOSES)[number];

/** 分片上传会话状态；completing = 已抢占合并权、正在合并，客户端应等待而非重新初始化 */
export const UPLOAD_SESSION_STATUSES = ['uploading', 'completing', 'completed', 'aborted'] as const;

/**
 * 分片上传单片最小字节数，也是客户端默认分片大小。
 * S3 / BOS 原生 multipart 要求非末片 ≥ 5 MiB（其余 provider 更宽松），取各 provider 最严值，
 * 避免所有分片传完后才在 complete 阶段被云端以 EntityTooSmall 拒绝。
 */
export const UPLOAD_CHUNK_MIN_BYTES = 5 * 1024 * 1024;

/**
 * 分片上传单片最大字节数。路由层 parseBody 会把整片读入内存，按 3 并发计每用户约 96 MB 在途；
 * 也远低于反向代理请求体上限（nginx client_max_body_size 100m）。
 * 与 UPLOAD_MAX_CHUNKS 相乘即分片上传可承载的最大文件（320 GiB），高于 files.uploadMaxSizeMb 的取值上限。
 */
export const UPLOAD_CHUNK_MAX_BYTES = 32 * 1024 * 1024;

/** 单个分片上传会话允许的最大片数：S3 / OSS / COS / OBS / BOS 原生 multipart 上限均为 10,000 */
export const UPLOAD_MAX_CHUNKS = 10_000;

// ─── 接口限流 ─────────────────────────────────────────────────────────────────

export const RATE_LIMIT_KEY_TYPES = ['ip', 'user', 'ip_path'] as const;
export type RateLimitKeyType = (typeof RATE_LIMIT_KEY_TYPES)[number];

export const RATE_LIMIT_KEY_TYPE_LABELS: Record<RateLimitKeyType, string> = {
  ip: 'IP 地址',
  user: '登录用户',
  ip_path: 'IP + 路径',
};

export const RATE_LIMIT_KEY_TYPE_OPTIONS: Array<{ value: RateLimitKeyType; label: string }> = createLabelOptions(
  RATE_LIMIT_KEY_TYPES,
  RATE_LIMIT_KEY_TYPE_LABELS,
);

/** enforce=超限拦截；monitor=观察模式（超限只记数不拦截，用于新规则安全调参） */
export const RATE_LIMIT_MODES = ['enforce', 'monitor'] as const;
export type RateLimitMode = (typeof RATE_LIMIT_MODES)[number];

export const RATE_LIMIT_MODE_LABELS: Record<RateLimitMode, string> = {
  enforce: '拦截',
  monitor: '观察',
};

export const RATE_LIMIT_MODE_OPTIONS: Array<{ value: RateLimitMode; label: string }> = createLabelOptions(
  RATE_LIMIT_MODES,
  RATE_LIMIT_MODE_LABELS,
);

/** fixed_window=固定窗口计数；sliding_window=两桶加权滑动窗口（消除窗口边界突刺） */
export const RATE_LIMIT_ALGORITHMS = ['fixed_window', 'sliding_window'] as const;
export type RateLimitAlgorithm = (typeof RATE_LIMIT_ALGORITHMS)[number];

export const RATE_LIMIT_ALGORITHM_LABELS: Record<RateLimitAlgorithm, string> = {
  fixed_window: '固定窗口',
  sliding_window: '滑动窗口',
};

export const RATE_LIMIT_ALGORITHM_OPTIONS: Array<{ value: RateLimitAlgorithm; label: string }> = createLabelOptions(
  RATE_LIMIT_ALGORITHMS,
  RATE_LIMIT_ALGORITHM_LABELS,
);

/** 限流窗口时长的表单输入单位（表单输入 值 × 单位 → windowMs） */
export const RATE_LIMIT_WINDOW_UNITS = ['second', 'minute', 'hour'] as const;
export type RateLimitWindowUnit = (typeof RATE_LIMIT_WINDOW_UNITS)[number];

export const RATE_LIMIT_WINDOW_UNIT_LABELS: Record<RateLimitWindowUnit, string> = {
  second: '秒',
  minute: '分钟',
  hour: '小时',
};

export const RATE_LIMIT_WINDOW_UNIT_OPTIONS: Array<{ value: RateLimitWindowUnit; label: string }> = createLabelOptions(
  RATE_LIMIT_WINDOW_UNITS,
  RATE_LIMIT_WINDOW_UNIT_LABELS,
);

/** 规则挂载来源：code=代码挂载；path=路径绑定；code_path=两者皆有；none=未生效（死规则） */
export const RATE_LIMIT_MOUNT_SOURCES = ['code', 'path', 'code_path', 'none'] as const;
export type RateLimitMountSource = (typeof RATE_LIMIT_MOUNT_SOURCES)[number];

export const RATE_LIMIT_MOUNT_SOURCE_LABELS: Record<RateLimitMountSource, string> = {
  code: '代码挂载',
  path: '路径绑定',
  code_path: '代码+路径',
  none: '未生效',
};

/** 手动封禁时长预设（秒） */
export const RATE_LIMIT_BAN_DURATION_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 600, label: '10 分钟' },
  { value: 3600, label: '1 小时' },
  { value: 24 * 3600, label: '24 小时' },
  { value: 7 * 24 * 3600, label: '7 天' },
];

export const FILE_ACCESS_STRATEGY_LABELS: Record<FileAccessStrategy, string> = {
  proxy: '服务端代理',
  presigned: '临时签名直链',
  'public-object': '公开直链（对象公共读）',
  'public-bucket': '公开直链（Bucket 公共读）',
  'public-domain': '公开直链（自定义域名 / CDN）',
};

export const FILE_ACCESS_STRATEGY_OPTIONS: Array<{ value: FileAccessStrategy; label: string }> = createLabelOptions(
  FILE_ACCESS_STRATEGIES,
  FILE_ACCESS_STRATEGY_LABELS,
);

export const FILE_UPLOAD_MODE_LABELS: Record<FileUploadMode, string> = {
  'server-proxy': '服务端中转',
  'browser-direct': '浏览器直传',
};

export const FILE_UPLOAD_MODE_OPTIONS: Array<{ value: FileUploadMode; label: string }> = createLabelOptions(
  FILE_UPLOAD_MODES,
  FILE_UPLOAD_MODE_LABELS,
);

export const FILE_BUCKET_ACL_LABELS: Record<FileBucketAcl, string> = {
  private: '私有',
  'public-read': '公共读',
  'public-read-write': '公共读写',
};

export const FILE_BUCKET_ACL_OPTIONS: Array<{ value: FileBucketAcl; label: string }> = createLabelOptions(
  FILE_BUCKET_ACLS,
  FILE_BUCKET_ACL_LABELS,
);

/** 临时签名有效期（秒）：默认 30 分钟，限制在 1 分钟 ~ 7 天（S3 SigV4 上限） */
export const PRESIGNED_EXPIRY_DEFAULT_SECONDS = 1800;

export const PRESIGNED_EXPIRY_MIN_SECONDS = 60;

export const PRESIGNED_EXPIRY_MAX_SECONDS = 604_800;

/** 存储提供方展示名（配置页/文件管理/统计面板统一复用） */
export const FILE_STORAGE_PROVIDER_LABELS: Record<(typeof FILE_STORAGE_PROVIDERS)[number], string> = {
  local: '本地磁盘',
  oss: '阿里云 OSS',
  s3: 'S3 兼容存储',
  cos: '腾讯云 COS',
  obs: '华为云 OBS',
  kodo: '七牛云 Kodo',
  bos: '百度云 BOS',
  azure: 'Azure Blob',
  sftp: 'SFTP',
};

/** 存储提供方下拉选项（与 FILE_STORAGE_PROVIDER_LABELS 自动同步） */
export const FILE_STORAGE_PROVIDER_OPTIONS: Array<{ value: (typeof FILE_STORAGE_PROVIDERS)[number]; label: string }> =
  createLabelOptions(FILE_STORAGE_PROVIDERS, FILE_STORAGE_PROVIDER_LABELS);

/** IP 访问控制拦截类型 */
export const IP_ACCESS_BLOCK_TYPES = ['blacklist', 'whitelist', 'invalid-ip'] as const;
export const IP_ACCESS_BLOCK_TYPE_OPTIONS = [
  { value: 'blacklist', label: '黑名单' },
  { value: 'whitelist', label: '白名单' },
  { value: 'invalid-ip', label: '来源地址无效' },
] as const satisfies readonly { value: (typeof IP_ACCESS_BLOCK_TYPES)[number]; label: string }[];

export type IpAccessBlockType = (typeof IP_ACCESS_BLOCK_TYPES)[number];

/** 操作日志结果筛选：按响应码归为成功 / 失败 */
export const OPERATION_LOG_RESULTS = ['success', 'fail'] as const;

export type OperationLogResult = (typeof OPERATION_LOG_RESULTS)[number];

export const OPERATION_LOG_RESULT_LABELS: Record<OperationLogResult, string> = {
  success: '成功',
  fail: '失败',
};

export const OPERATION_LOG_RESULT_OPTIONS: Array<{ value: OperationLogResult; label: string }> = createLabelOptions(
  OPERATION_LOG_RESULTS,
  OPERATION_LOG_RESULT_LABELS,
);

// ─── 意见反馈 ─────────────────────────────────────────────────────────────────

export const USER_FEEDBACK_CATEGORIES = ['suggestion', 'bug', 'ux', 'other'] as const;

export type UserFeedbackCategory = (typeof USER_FEEDBACK_CATEGORIES)[number];

export const USER_FEEDBACK_CATEGORY_LABELS: Record<UserFeedbackCategory, string> = {
  suggestion: '功能建议',
  bug: '问题反馈',
  ux: '体验问题',
  other: '其他',
};

export const USER_FEEDBACK_STATUSES = ['pending', 'processing', 'resolved', 'ignored'] as const;

export type UserFeedbackStatus = (typeof USER_FEEDBACK_STATUSES)[number];

export const USER_FEEDBACK_STATUS_LABELS: Record<UserFeedbackStatus, string> = {
  pending: '待处理',
  processing: '处理中',
  resolved: '已解决',
  ignored: '已忽略',
};

// ─── 数据脱敏 ─────────────────────────────────────────────────────────────────
// 脱敏类型枚举与原语定义在 core/sensitive.ts（契约声明 `sensitive()` 需要它，且不能反向依赖 platform）

export { MASK_TYPES, MASK_TYPE_LABELS, MASK_TYPE_OPTIONS, type MaskType } from '../core/sensitive';

/** 免脱敏权限：拥有者对全部字段直接看到明文（策略可另配更细的豁免权限） */
export const DATA_MASK_BYPASS_PERMISSION = 'system:data-mask:bypass';

/** 按需查看明文权限：逐次调用 reveal 接口并留审计 */
export const DATA_MASK_REVEAL_PERMISSION = 'system:data-mask:reveal';

export const CRON_JOB_STATUSES = ['enabled', 'disabled'] as const;

export type CronJobStatus = (typeof CRON_JOB_STATUSES)[number];

/** 定时任务错过窗口后的补齐策略：skip 等下一个周期；once 只补跑缺口内最近一次。 */
export const CRON_MISSED_POLICIES = ['skip', 'once'] as const;

export type CronMissedPolicy = (typeof CRON_MISSED_POLICIES)[number];

export const CRON_MISSED_POLICY_LABELS: Record<CronMissedPolicy, string> = {
  skip: '跳过缺失周期',
  once: '恢复后补跑一次',
};

export const CRON_MISSED_POLICY_OPTIONS = createLabelOptionsFromMap(CRON_MISSED_POLICY_LABELS);

/** 定时任务调度精度：minute 按分钟最多一次；second 对含秒的 6 段 Cron 每秒级触发。 */
export const CRON_SCHEDULE_PRECISIONS = ['minute', 'second'] as const;

export type CronSchedulePrecision = (typeof CRON_SCHEDULE_PRECISIONS)[number];

export const CRON_SCHEDULE_PRECISION_LABELS: Record<CronSchedulePrecision, string> = {
  minute: '分钟级',
  second: '秒级（6 段 Cron）',
};

export const CRON_SCHEDULE_PRECISION_OPTIONS = createLabelOptionsFromMap(CRON_SCHEDULE_PRECISION_LABELS);

/** 与 pg-boss expireInSeconds 上限一致（14 天）。 */
export const CRON_MONITOR_TIMEOUT_MAX_SECONDS = 1_209_600;

export const CRON_RUN_STATUSES = ['success', 'fail', 'running', 'timeout'] as const;

export type CronRunStatus = (typeof CRON_RUN_STATUSES)[number];

/** 定时任务执行状态标签（列表页/仪表盘统一复用） */
export const CRON_RUN_STATUS_LABELS: Record<(typeof CRON_RUN_STATUSES)[number], string> = {
  success: '成功',
  fail: '失败',
  running: '运行中',
  timeout: '超时',
};

export const CRON_RUN_STATUS_OPTIONS = createLabelOptionsFromMap(CRON_RUN_STATUS_LABELS);

/** 执行触发方式：计划触发 / 手动执行 / 失败后重试 */
export const CRON_RUN_TRIGGERS = ['schedule', 'manual', 'retry'] as const;

export type CronRunTrigger = (typeof CRON_RUN_TRIGGERS)[number];

export const CRON_RUN_TRIGGER_LABELS: Record<CronRunTrigger, string> = {
  schedule: '计划',
  manual: '手动',
  retry: '重试',
};

export const CRON_RUN_TRIGGER_OPTIONS = createLabelOptionsFromMap(CRON_RUN_TRIGGER_LABELS);

/** 执行概览健康提醒类型 */
export const CRON_ALERT_TYPES = [
  'consecutive_fail',
  'missed_run',
  'running_timeout',
  'near_timeout',
  'slow_tail',
  'low_success_rate',
  'never_run',
] as const;

export type CronAlertType = (typeof CRON_ALERT_TYPES)[number];

export const CRON_ALERT_TYPE_LABELS: Record<CronAlertType, string> = {
  consecutive_fail: '连续失败',
  missed_run: '未按计划执行',
  running_timeout: '运行超时',
  near_timeout: '接近超时',
  slow_tail: '耗时波动大',
  low_success_rate: '成功率偏低',
  never_run: '从未执行',
};

export const CRON_ALERT_LEVELS = ['danger', 'warning', 'info'] as const;

export type CronAlertLevel = (typeof CRON_ALERT_LEVELS)[number];

/**
 * pg-boss 运维警告类型（`boss.on('warning')` 的 `data.type`），与 pg-boss `WarningType` 对齐；
 * `schema_drift` / `bam_failed` 是我们基于 detectSchemaDrift() / bam 事件补充的自有类型。
 * 未列出的新类型按原字符串透传。
 */
export const SCHEDULER_WARNING_TYPES = [
  'slow_query',
  'queue_backlog',
  'clock_skew',
  'listen_notify_unavailable',
  'invalid_schedule',
  'index_bloat',
  'xmin_horizon',
  'autovacuum_disabled',
  'monitor_backoff',
  'schema_drift',
  'bam_failed',
] as const;

export type SchedulerWarningType = (typeof SCHEDULER_WARNING_TYPES)[number];

export const SCHEDULER_WARNING_LABELS: Record<SchedulerWarningType, string> = {
  slow_query: '慢查询',
  queue_backlog: '队列积压',
  clock_skew: '时钟偏差',
  listen_notify_unavailable: 'LISTEN/NOTIFY 不可用',
  invalid_schedule: '调度表达式无效',
  index_bloat: '索引膨胀',
  xmin_horizon: '事务视界被占用，vacuum 无法回收',
  autovacuum_disabled: 'autovacuum 已关闭',
  monitor_backoff: '监控统计退避',
  schema_drift: 'pg-boss schema 漂移',
  bam_failed: '异步索引迁移失败',
};

/** 需要运维介入的警告类型（其余仅提示） */
export const SCHEDULER_WARNING_SEVERE_TYPES: readonly SchedulerWarningType[] = [
  'queue_backlog',
  'xmin_horizon',
  'autovacuum_disabled',
  'listen_notify_unavailable',
  'invalid_schedule',
  'schema_drift',
  'bam_failed',
];

/** 未知类型回退为原始字符串 */
export function schedulerWarningLabel(type: string): string {
  return (SCHEDULER_WARNING_LABELS as Record<string, string>)[type] ?? type;
}

// ─── 服务进程角色 ─────────────────────────────────────────────────────────────

/**
 * 服务进程角色（`ZENITH_ROLES` 环境变量，逗号分隔；`all` = 全部）：
 * - `api`：HTTP / WebSocket / IoT 接入、CMS SSR、终端会话；只向 pg-boss 投递作业，不执行
 * - `worker`：任务中心、系统周期任务、业务定时任务与后台作业的执行方
 * 一个进程可同时承担多个角色（单机部署 / 本地开发）。
 */
export const PROCESS_ROLES = ['api', 'worker'] as const;

export type ProcessRole = (typeof PROCESS_ROLES)[number];

export const PROCESS_ROLE_LABELS: Record<ProcessRole, string> = {
  api: 'API',
  worker: 'Worker',
};

// ─── 系统调度 ─────────────────────────────────────────────────────────────────

export const SYSTEM_SCHEDULER_TASK_TYPES = ['recurring', 'queue'] as const;

export const MONITOR_SYSTEM_TASKS = {
  sampling: {
    name: 'monitor-metrics-persist',
    title: '系统指标与采样落库',
    module: '系统监控',
    cronExpression: '* * * * *',
    description:
      '每分钟将系统指标快照、pg_stat_statements Top SQL 采样与 WebSocket 连接趋势采样落库；SQL 采样间隔由「SQL 监控」设置控制。',
    allowManualRun: true,
  },
  alerts: {
    name: 'monitor-alert-evaluate',
    title: '监控告警评估',
    module: '系统监控',
    cronExpression: '* * * * *',
    description: '每分钟评估启用的监控告警规则，记录触发、持续和恢复状态。',
    allowManualRun: true,
    manualSingleton: true,
  },
} as const;

export type SystemSchedulerTaskType = (typeof SYSTEM_SCHEDULER_TASK_TYPES)[number];

export const SYSTEM_SCHEDULER_RUN_STATUSES = ['running', 'success', 'failed'] as const;

export type SystemSchedulerRunStatus = (typeof SYSTEM_SCHEDULER_RUN_STATUSES)[number];

export const SYSTEM_SCHEDULER_TRIGGER_TYPES = ['schedule', 'manual', 'queue'] as const;

export type SystemSchedulerTriggerType = (typeof SYSTEM_SCHEDULER_TRIGGER_TYPES)[number];

/** 系统调度告警渠道（与 `SystemSchedulerAlertChannel` 一致） */
export const SYSTEM_SCHEDULER_ALERT_CHANNELS = ['inapp', 'email', 'webhook'] as const;

/** 运行日志的告警筛选：全部 / 有告警 / 告警未确认 */
export const SYSTEM_SCHEDULER_ALERT_FILTERS = ['all', 'alerted', 'unacked'] as const;

export type SystemSchedulerAlertFilter = (typeof SYSTEM_SCHEDULER_ALERT_FILTERS)[number];

/** 内置「Zenith 助手」系统号 code（全局唯一、内置不可删、全员订阅） */
export const SYSTEM_CHANNEL_CODE = 'system-assistant';

/** 地区层级（省 / 地 / 县三级） */
export const REGION_LEVELS = ['province', 'city', 'county'] as const;

export type RegionLevel = (typeof REGION_LEVELS)[number];

/** 地区层级标签（regions 前端页面 / server 导出统一复用） */
export const REGION_LEVEL_LABELS: Record<RegionLevel, string> = {
  province: '省级',
  city: '地级',
  county: '县级',
};

// ─── 系统监控告警指标 ─────────────────────────────────────────────────────────

/** 指标分组：决定告警规则表单里下拉的分组顺序 */
export const MONITOR_METRIC_GROUPS = [
  'infra',
  'scheduler',
  'workflow',
  'payment',
  'openPlatform',
  'analytics',
] as const;

export type MonitorMetricGroup = (typeof MONITOR_METRIC_GROUPS)[number];

export const MONITOR_METRIC_GROUP_LABELS: Record<MonitorMetricGroup, string> = {
  infra: '基础设施',
  scheduler: '后台调度',
  workflow: '流程引擎',
  payment: '支付',
  openPlatform: '开放平台',
  analytics: '数据分析',
};

/** 指标单位：决定阈值输入提示与数值格式化口径 */
export type MonitorMetricUnit = 'percent' | 'count' | 'bps' | 'ms' | 'score' | 'number';

/**
 * 指标的取值范围口径：
 * - `global`：宿主机 / 平台级指标，与租户无关，所有规则读同一个值
 * - `tenant`：业务指标，按规则所属租户过滤；平台级规则（tenantId 为空）取全平台汇总
 */
export type MonitorMetricScope = 'global' | 'tenant';

export interface MonitorMetricMeta {
  label: string;
  group: MonitorMetricGroup;
  unit: MonitorMetricUnit;
  scope: MonitorMetricScope;
  /** 指标口径说明：告警规则表单与文档共用，避免「阈值填多少」靠猜 */
  description: string;
}

/**
 * 监控告警可选指标全集（SSOT）。
 * pgEnum、Zod enum、TS union、前端下拉、告警评估器的快照字段全部由此派生，
 * 新增指标只需在此登记一项 + 在快照采集处补一个取数。
 */
export const MONITOR_METRICS = [
  // 基础设施
  'cpu',
  'memory',
  'disk',
  'swap',
  'load1',
  'procCpu',
  'heap',
  'loopLag',
  'qps',
  'errorRate',
  'netRxBps',
  'netTxBps',
  'diskReadBps',
  'diskWriteBps',
  'logErrorPerMin',
  'logWarnPerMin',
  // 后台调度（api / worker 拆分部署的执行面健康）
  'schedulerWorkerNodes',
  'schedulerQueueBacklog',
  'jobsBacklog',
  'jobsStuck',
  'jobsDead',
  'jobsFailed1h',
  // 流程引擎
  'workflowHealth',
  'workflowBacklog',
  'workflowDeadLetter',
  'workflowFailureRate',
  'workflowStuckRunning',
  // 支付
  'paymentFailureRate',
  'paymentStuckPaying',
  'paymentReconDiff',
  'paymentEventBacklog',
  'paymentWebhookFailureRate',
  // 开放平台
  'openApiErrorRate',
  'openApiAppErrorRate',
  'openWebhookFailureRate',
  'openWebhookDisabledSubs',
  // 数据分析
  'replayStorageMb',
] as const;

export type MonitorMetric = (typeof MONITOR_METRICS)[number];

export const MONITOR_METRIC_META: Record<MonitorMetric, MonitorMetricMeta> = {
  jobsBacklog: {
    label: '作业总积压',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description: '已到期未领取的作业数；业务镜像行不重复计数',
  },
  jobsStuck: {
    label: '作业卡死数',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description: '超过各域自动推进或回收窗口仍未推进的作业数',
  },
  jobsDead: {
    label: '作业死信数',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description: '各作业源重试耗尽的死信总数',
  },
  jobsFailed1h: {
    label: '近 1h 作业失败',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description: '按各域执行结束时间统计近一小时失败数',
  },
  cpu: { label: 'CPU 使用率', group: 'infra', unit: 'percent', scope: 'global', description: '宿主机 CPU 使用率' },
  memory: {
    label: '内存使用率',
    group: 'infra',
    unit: 'percent',
    scope: 'global',
    description: '宿主机物理内存使用率',
  },
  disk: {
    label: '磁盘使用率',
    group: 'infra',
    unit: 'percent',
    scope: 'global',
    description: '所有挂载点中最高的磁盘使用率',
  },
  swap: { label: 'Swap 使用率', group: 'infra', unit: 'percent', scope: 'global', description: '交换分区使用率' },
  load1: { label: '系统负载(1m)', group: 'infra', unit: 'number', scope: 'global', description: '1 分钟平均负载' },
  procCpu: {
    label: '进程 CPU',
    group: 'infra',
    unit: 'percent',
    scope: 'global',
    description: 'Node 进程自身 CPU 占用',
  },
  heap: { label: '堆内存使用率', group: 'infra', unit: 'percent', scope: 'global', description: 'V8 堆内存使用率' },
  loopLag: {
    label: '事件循环延迟',
    group: 'infra',
    unit: 'ms',
    scope: 'global',
    description: '近一个采样周期（约 10s）内事件循环延迟峰值（max），对同步阻塞尖峰敏感',
  },
  qps: { label: '请求 QPS', group: 'infra', unit: 'number', scope: 'global', description: 'HTTP 每秒请求数' },
  errorRate: { label: 'HTTP 错误率', group: 'infra', unit: 'percent', scope: 'global', description: 'HTTP 5xx 占比' },
  netRxBps: { label: '网络下行', group: 'infra', unit: 'bps', scope: 'global', description: '网卡接收速率' },
  netTxBps: { label: '网络上行', group: 'infra', unit: 'bps', scope: 'global', description: '网卡发送速率' },
  diskReadBps: { label: '磁盘读取', group: 'infra', unit: 'bps', scope: 'global', description: '磁盘读取速率' },
  diskWriteBps: { label: '磁盘写入', group: 'infra', unit: 'bps', scope: 'global', description: '磁盘写入速率' },
  logErrorPerMin: {
    label: '日志 ERROR 频率',
    group: 'infra',
    unit: 'number',
    scope: 'global',
    description: '近 5 分钟应用日志 ERROR 级别平均每分钟条数；覆盖后台任务、事件订阅者等 HTTP 之外的错误',
  },
  logWarnPerMin: {
    label: '日志 WARN 频率',
    group: 'infra',
    unit: 'number',
    scope: 'global',
    description: '近 5 分钟应用日志 WARN 级别平均每分钟条数',
  },

  schedulerWorkerNodes: {
    label: '后台 worker 进程数',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description:
      '近 90 秒内有心跳的 worker 角色进程数。为 0 时任务中心 / 定时任务 / 系统作业只会排队而无人执行，建议规则 < 1；该指标在 api 进程上也会被评估，worker 全部下线时告警仍能发出',
  },
  schedulerQueueBacklog: {
    label: '后台作业积压',
    group: 'scheduler',
    unit: 'count',
    scope: 'global',
    description:
      '全部 pg-boss 队列中已到执行时间、等待 worker 领取的作业总数（不含延后执行的作业）；持续偏高说明 worker 副本不足，可作为 worker 扩容信号',
  },

  workflowHealth: {
    label: '流程引擎健康分',
    group: 'workflow',
    unit: 'score',
    scope: 'global',
    description: '最近一次引擎健康快照的综合评分（越低越差，建议用 < 比较）',
  },
  workflowBacklog: {
    label: '流程引擎队列积压',
    group: 'workflow',
    unit: 'count',
    scope: 'global',
    description: '最近一次健康快照的各队列待处理作业总数',
  },
  workflowDeadLetter: {
    label: '流程作业死信数',
    group: 'workflow',
    unit: 'count',
    scope: 'global',
    description: '重试耗尽进入死信的流程作业数',
  },
  workflowFailureRate: {
    label: '流程作业失败率',
    group: 'workflow',
    unit: 'percent',
    scope: 'global',
    description: '近 60 分钟流程作业执行失败占比',
  },
  workflowStuckRunning: {
    label: '流程作业卡死数',
    group: 'workflow',
    unit: 'count',
    scope: 'global',
    description: '领取后超过 30 分钟未结束的流程作业数',
  },

  paymentFailureRate: {
    label: '支付失败率',
    group: 'payment',
    unit: 'percent',
    scope: 'tenant',
    description: '近 60 分钟内到达终态的订单中支付失败占比（分母为成功 + 失败，不含用户主动放弃的关单）',
  },
  paymentStuckPaying: {
    label: '支付卡单数',
    group: 'payment',
    unit: 'count',
    scope: 'tenant',
    description: '进入「支付中」后超过 30 分钟仍未拿到终态结果的订单数，通常意味着渠道回调链路异常',
  },
  paymentReconDiff: {
    label: '对账差异待处理',
    group: 'payment',
    unit: 'count',
    scope: 'tenant',
    description: '对账比对出的差异条目中仍未人工处理（handleStatus=pending）的数量',
  },
  paymentEventBacklog: {
    label: '支付事件积压',
    group: 'payment',
    unit: 'count',
    scope: 'tenant',
    description: '支付事件未成功派发的条数：待派发超过 5 分钟，或重试耗尽已置失败',
  },
  paymentWebhookFailureRate: {
    label: '支付回调失败率',
    group: 'payment',
    unit: 'percent',
    scope: 'tenant',
    description: '近 60 分钟商户 Webhook 投递中失败占比',
  },

  openApiErrorRate: {
    label: '开放 API 错误率',
    group: 'openPlatform',
    unit: 'percent',
    scope: 'global',
    description: '近 60 分钟全部开放 API 调用的失败占比',
  },
  openApiAppErrorRate: {
    label: '单应用最高错误率',
    group: 'openPlatform',
    unit: 'percent',
    scope: 'global',
    description: '近 60 分钟按应用统计的最高错误率（仅统计调用量 ≥ 20 次的应用，避免小样本噪声）',
  },
  openWebhookFailureRate: {
    label: '应用 Webhook 失败率',
    group: 'openPlatform',
    unit: 'percent',
    scope: 'global',
    description: '近 60 分钟应用事件 Webhook 投递失败占比',
  },
  openWebhookDisabledSubs: {
    label: '自动停用订阅数',
    group: 'openPlatform',
    unit: 'count',
    scope: 'global',
    description: '因连续投递失败被自动停用的应用 Webhook 订阅数',
  },

  replayStorageMb: {
    label: '回放存储占用',
    group: 'analytics',
    unit: 'number',
    scope: 'global',
    description: '会话回放录像的当前总占用（MB）；建议阈值设为配额的 75%~90%，在滚动淘汰触发前收到预警',
  },
};

export const MONITOR_METRIC_LABELS: Record<MonitorMetric, string> = Object.fromEntries(
  MONITOR_METRICS.map((metric) => [metric, MONITOR_METRIC_META[metric].label]),
) as Record<MonitorMetric, string>;

export const MONITOR_METRIC_OPTIONS: Array<{ value: MonitorMetric; label: string }> = createLabelOptions(
  MONITOR_METRICS,
  MONITOR_METRIC_LABELS,
);

/** 按分组聚合的下拉选项（分组内保持 MONITOR_METRICS 的声明顺序） */
export const MONITOR_METRIC_GROUPED_OPTIONS: Array<{
  group: MonitorMetricGroup;
  label: string;
  children: Array<{ value: MonitorMetric; label: string }>;
}> = MONITOR_METRIC_GROUPS.map((group) => ({
  group,
  label: MONITOR_METRIC_GROUP_LABELS[group],
  children: MONITOR_METRICS.filter((metric) => MONITOR_METRIC_META[metric].group === group).map((metric) => ({
    value: metric,
    label: MONITOR_METRIC_LABELS[metric],
  })),
}));

/** 需要按规则租户重新取数的业务指标 */
export const TENANT_SCOPED_MONITOR_METRICS: MonitorMetric[] = MONITOR_METRICS.filter(
  (metric) => MONITOR_METRIC_META[metric].scope === 'tenant',
);

// ─── 告警级别 / 事件状态 / 通知派发结果（枚举 SSOT）──────────────────────────
export const MONITOR_ALERT_OPERATORS = ['gt', 'gte', 'lt', 'lte'] as const;

export type MonitorAlertOperator = (typeof MONITOR_ALERT_OPERATORS)[number];

/** 规则运行态：ok=正常；firing=告警中 */
export const MONITOR_ALERT_STATES = ['ok', 'firing'] as const;

export type MonitorAlertState = (typeof MONITOR_ALERT_STATES)[number];

export const MONITOR_ALERT_STATE_LABELS: Record<MonitorAlertState, string> = {
  ok: '未触发',
  firing: '告警中',
};

export const MONITOR_ALERT_STATE_OPTIONS: Array<{ value: MonitorAlertState; label: string }> = createLabelOptions(
  MONITOR_ALERT_STATES,
  MONITOR_ALERT_STATE_LABELS,
);

export const MONITOR_ALERT_LEVELS = ['info', 'warning', 'critical'] as const;

export type MonitorAlertLevel = (typeof MONITOR_ALERT_LEVELS)[number];

export const MONITOR_ALERT_LEVEL_LABELS: Record<(typeof MONITOR_ALERT_LEVELS)[number], string> = {
  info: '提示',
  warning: '警告',
  critical: '严重',
};

export const MONITOR_ALERT_LEVEL_OPTIONS: Array<{ value: (typeof MONITOR_ALERT_LEVELS)[number]; label: string }> =
  MONITOR_ALERT_LEVELS.map((level) => ({ value: level, label: MONITOR_ALERT_LEVEL_LABELS[level] }));

export const MONITOR_ALERT_EVENT_STATUSES = ['firing', 'resolved'] as const;

export type MonitorAlertEventStatus = (typeof MONITOR_ALERT_EVENT_STATUSES)[number];

export const MONITOR_ALERT_EVENT_STATUS_LABELS: Record<(typeof MONITOR_ALERT_EVENT_STATUSES)[number], string> = {
  firing: '告警中',
  resolved: '已恢复',
};

export const MONITOR_ALERT_EVENT_STATUS_OPTIONS: Array<{
  value: (typeof MONITOR_ALERT_EVENT_STATUSES)[number];
  label: string;
}> = MONITOR_ALERT_EVENT_STATUSES.map((status) => ({
  value: status,
  label: MONITOR_ALERT_EVENT_STATUS_LABELS[status],
}));

/**
 * 告警通知的派发结果。
 *
 * `skipped` 表示规则没有配置任何可派发的渠道，与「派发失败」是两回事——
 * 二者混为一谈会让「配了渠道却没收到通知」这类故障无法从列表上被发现。
 */
export const MONITOR_ALERT_NOTIFY_STATUSES = ['skipped', 'success', 'partial', 'failed'] as const;

export type MonitorAlertNotifyStatus = (typeof MONITOR_ALERT_NOTIFY_STATUSES)[number];

export const MONITOR_ALERT_NOTIFY_STATUS_LABELS: Record<MonitorAlertNotifyStatus, string> = {
  skipped: '未通知',
  success: '已送达',
  partial: '部分失败',
  failed: '发送失败',
};

export const MONITOR_ALERT_NOTIFY_STATUS_OPTIONS: Array<{ value: MonitorAlertNotifyStatus; label: string }> =
  MONITOR_ALERT_NOTIFY_STATUSES.map((status) => ({ value: status, label: MONITOR_ALERT_NOTIFY_STATUS_LABELS[status] }));

/**
 * 告警的人工处理状态，与系统判定的 `status`（firing / resolved）正交。
 *
 * 指标自己掉回阈值下方只说明系统恢复了，不代表有人看过、查过原因。
 * 把两者合成一个状态会让「没人管的告警」被自动恢复悄悄掩盖，因此单独建模。
 */
export const MONITOR_ALERT_HANDLE_STATUSES = ['pending', 'acknowledged', 'closed'] as const;

export type MonitorAlertHandleStatus = (typeof MONITOR_ALERT_HANDLE_STATUSES)[number];

export const MONITOR_ALERT_HANDLE_STATUS_LABELS: Record<MonitorAlertHandleStatus, string> = {
  pending: '待处理',
  acknowledged: '处理中',
  closed: '已处理',
};

export const MONITOR_ALERT_HANDLE_STATUS_OPTIONS: Array<{ value: MonitorAlertHandleStatus; label: string }> =
  MONITOR_ALERT_HANDLE_STATUSES.map((status) => ({ value: status, label: MONITOR_ALERT_HANDLE_STATUS_LABELS[status] }));

/** 告警概览的时间范围 */
export const MONITOR_ALERT_OVERVIEW_RANGES = ['24h', '7d', '30d'] as const;

export type MonitorAlertOverviewRange = (typeof MONITOR_ALERT_OVERVIEW_RANGES)[number];

export const MONITOR_ALERT_OVERVIEW_RANGE_LABELS: Record<MonitorAlertOverviewRange, string> = {
  '24h': '近 24 小时',
  '7d': '近 7 天',
  '30d': '近 30 天',
};

export const MONITOR_ALERT_OVERVIEW_RANGE_OPTIONS: Array<{ value: MonitorAlertOverviewRange; label: string }> =
  MONITOR_ALERT_OVERVIEW_RANGES.map((range) => ({ value: range, label: MONITOR_ALERT_OVERVIEW_RANGE_LABELS[range] }));

/** 历史监控趋势的时间范围 */
export const MONITOR_HISTORY_RANGES = ['1h', '6h', '24h', '7d', '30d'] as const;

export type MonitorHistoryRange = (typeof MONITOR_HISTORY_RANGES)[number];

export const SQL_MONITOR_SESSION_ACTIONS = ['cancel', 'terminate'] as const;
export type SqlMonitorSessionAction = (typeof SQL_MONITOR_SESSION_ACTIONS)[number];

export const SQL_MONITOR_QUERY_SORTS = [
  'totalMs',
  'meanMs',
  'calls',
  'rows',
  'sharedBlksRead',
  'tempBlksRead',
] as const;
export type SqlMonitorQuerySort = (typeof SQL_MONITOR_QUERY_SORTS)[number];
export const SQL_MONITOR_QUERY_SORT_LABELS: Record<SqlMonitorQuerySort, string> = {
  totalMs: '总耗时',
  meanMs: '平均耗时',
  calls: '调用次数',
  rows: '返回行数',
  sharedBlksRead: '读取块数',
  tempBlksRead: '临时读块',
};
export const SQL_MONITOR_QUERY_SORT_OPTIONS = SQL_MONITOR_QUERY_SORTS.map((value) => ({
  value,
  label: SQL_MONITOR_QUERY_SORT_LABELS[value],
}));

/** 各时间范围的回看窗口与聚合分桶（秒）：服务端分桶查询与 Demo Mock 生成同源 */
export const MONITOR_HISTORY_RANGE_CONFIG: Record<MonitorHistoryRange, { windowSec: number; bucketSec: number }> = {
  '1h': { windowSec: 3600, bucketSec: 60 },
  '6h': { windowSec: 6 * 3600, bucketSec: 120 },
  '24h': { windowSec: 24 * 3600, bucketSec: 300 },
  '7d': { windowSec: 7 * 24 * 3600, bucketSec: 1800 },
  '30d': { windowSec: 30 * 24 * 3600, bucketSec: 7200 },
};

const BYTE_RATE_UNITS = ['B/s', 'KB/s', 'MB/s', 'GB/s'];

function formatByteRate(value: number): string {
  let v = value;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < BYTE_RATE_UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${Math.round(v * 10) / 10} ${BYTE_RATE_UNITS[i]}`;
}

/**
 * 指标数值展示格式化（告警消息、规则列表、阈值回显共用）。
 * 服务端与前端必须同源，否则「告警邮件写 12%、列表显示 12」这类偏差无法被测试发现。
 */
export function formatMonitorMetricValue(metric: MonitorMetric, value: number): string {
  switch (MONITOR_METRIC_META[metric]?.unit) {
    case 'percent':
      return `${Math.round(value * 10) / 10}%`;
    case 'score':
      return `${Math.round(value)} 分`;
    case 'count':
      return `${Math.round(value)} 项`;
    case 'ms':
      return `${Math.round(value * 100) / 100}ms`;
    case 'bps':
      return formatByteRate(value);
    case 'number':
      return `${Math.round(value * 100) / 100}`;
    default:
      return `${value}`;
  }
}

// ─── 链路追踪 ─────────────────────────────────────────────────────────────────
/** 时间线节点类型（一次操作的各类留痕锚点） */
export const TRACE_NODE_KINDS = ['request', 'job', 'event', 'notification', 'task'] as const;

export type TraceNodeKind = (typeof TRACE_NODE_KINDS)[number];

export const TRACE_NODE_KIND_LABELS: Record<TraceNodeKind, string> = {
  request: 'HTTP 请求',
  job: '后台作业',
  event: '领域事件',
  notification: '通知派发',
  task: '异步任务',
};

/** 归一后的节点状态（各锚点表状态收敛为四态） */
export const TRACE_NODE_STATUSES = ['success', 'failed', 'running', 'pending'] as const;

export type TraceNodeStatus = (typeof TRACE_NODE_STATUSES)[number];

export const TRACE_NODE_STATUS_LABELS: Record<TraceNodeStatus, string> = {
  success: '成功',
  failed: '失败',
  running: '进行中',
  pending: '待处理',
};
export const JOB_SOURCE_KEYS = [
  'scheduler-queue',
  'async-task',
  'export-job',
  'cron-job',
  'workflow-job',
  'domain-event-consumer',
  'notification-outbox',
  'webhook-delivery',
  'directory-sync',
  'db-backup',
  'entity-watch-delivery',
  'cms-telemetry-outbox',
  'payment-event-outbox',
  'drive-rendition',
  'report-delivery',
  'report-dq',
  'payment-recon',
  'deploy-run',
  'broadcast',
  'cms-pipeline',
  'scheduled-dispatch',
] as const;
export const JOB_MONITOR_SCHEDULE_GRACE_MS = 3 * 60_000;
export const JOB_SOURCE_CATEGORIES = ['runtime', 'delivery', 'business', 'schedule'] as const;
export type JobSourceCategory = (typeof JOB_SOURCE_CATEGORIES)[number];
export const JOB_SOURCE_CATEGORY_LABELS = {
  runtime: '执行运行时',
  delivery: '事件与内容投递',
  business: '业务作业',
  schedule: '到期调度',
} as const;
export const JOB_MONITOR_DIRECTORY_STUCK_MS = 60 * 60_000;
export const JOB_MONITOR_BACKUP_STUCK_MS = 2 * 60 * 60_000;
export const JOB_MONITOR_BACKUP_PENDING_STUCK_MS = 10 * 60_000;
export type JobSourceKey = (typeof JOB_SOURCE_KEYS)[number];
export const JOB_HEALTH_LEVELS = ['ok', 'warn', 'critical', 'unavailable'] as const;
export type JobHealthLevel = (typeof JOB_HEALTH_LEVELS)[number];
export const JOB_HEALTH_LABELS = { ok: '正常', warn: '警告', critical: '严重', unavailable: '不可用' } as const;
export const JOB_HEALTH_OPTIONS = JOB_HEALTH_LEVELS.map((value) => ({ value, label: JOB_HEALTH_LABELS[value] }));
export const JOB_MONITOR_DEFAULT_THRESHOLDS = {
  oldestPendingWarnSec: 300,
  oldestPendingCriticalSec: 1800,
  failureRateWarn: 0.1,
  failureRateCritical: 0.3,
  failureRateMinSample: 20,
  deadLevel: 'warn' as const,
  stuckLevel: 'critical' as const,
};
export type JobMonitorThresholds = Omit<typeof JOB_MONITOR_DEFAULT_THRESHOLDS, 'deadLevel' | 'stuckLevel'> & {
  deadLevel: 'warn' | 'critical';
  stuckLevel: 'warn' | 'critical';
};
export const JOB_MONITOR_TREND_RANGES = ['1h', '6h', '24h', '7d'] as const;
export type JobMonitorTrendRange = (typeof JOB_MONITOR_TREND_RANGES)[number];
export const JOB_MONITOR_TREND_RANGE_LABELS = {
  '1h': '近 1 小时',
  '6h': '近 6 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
} as const;
export const JOB_MONITOR_TREND_RANGE_OPTIONS = JOB_MONITOR_TREND_RANGES.map((value) => ({
  value,
  label: JOB_MONITOR_TREND_RANGE_LABELS[value],
}));
// ─── 通用业务编号 ─────────────────────────────────────────────────────────
export const NUMBERING_RESET_PERIODS = ['never', 'daily', 'monthly', 'yearly'] as const;
export type NumberingResetPeriod = (typeof NUMBERING_RESET_PERIODS)[number];
export const NUMBERING_RESET_PERIOD_LABELS: Record<NumberingResetPeriod, string> = {
  never: '不重置',
  daily: '按日',
  monthly: '按月',
  yearly: '按年',
};
export const NUMBERING_RESET_PERIOD_OPTIONS = NUMBERING_RESET_PERIODS.map((value) => ({
  value,
  label: NUMBERING_RESET_PERIOD_LABELS[value],
}));
export const NUMBERING_SCOPES = ['global', 'tenant', 'owner', 'department'] as const;
export type NumberingScope = (typeof NUMBERING_SCOPES)[number];
export const NUMBERING_SCOPE_LABELS: Record<NumberingScope, string> = {
  global: '全局',
  tenant: '租户',
  owner: '业务对象',
  department: '部门',
};
export const NUMBERING_SCOPE_OPTIONS = NUMBERING_SCOPES.map((value) => ({
  value,
  label: NUMBERING_SCOPE_LABELS[value],
}));
export const NUMBERING_SCENE_CODES = [
  'workflow.instance',
  'biz.leave',
  'payment.order',
  'payment.refund',
  'payment.transfer',
  'payment.preauth',
  'payment.sharing',
  'payment.settlement',
  'payment.risk',
  'payment.link',
  'payment.contract',
  'payment.dispute',
  'payment.deduction',
  'payment.capture',
] as const;
export type NumberingSceneCode = (typeof NUMBERING_SCENE_CODES)[number];
export const NUMBERING_DATE_TOKENS = [
  'YYYYMMDDHHmmss',
  'YYYYMMDD',
  'YYYYMM',
  'YYMMDD',
  'HHmmss',
  'YYYY',
  'YY',
  'MM',
  'DD',
  'HH',
  'mm',
  'ss',
] as const;
export const NUMBERING_DATE_TOKEN_METADATA: Record<
  (typeof NUMBERING_DATE_TOKENS)[number],
  { label: string; example: string }
> = {
  YYYYMMDDHHmmss: { label: '年月日时分秒', example: '20261011143005' },
  YYYYMMDD: { label: '年月日', example: '20261011' },
  YYYYMM: { label: '年月', example: '202610' },
  YYMMDD: { label: '两位年月日', example: '261011' },
  HHmmss: { label: '时分秒', example: '143005' },
  YYYY: { label: '四位年份', example: '2026' },
  YY: { label: '两位年份', example: '26' },
  MM: { label: '月份', example: '10' },
  DD: { label: '日期', example: '11' },
  HH: { label: '小时', example: '14' },
  mm: { label: '分钟', example: '30' },
  ss: { label: '秒钟', example: '05' },
};
export const NUMBERING_UNIQUE_SCOPES = ['global', 'tenant', 'owner'] as const;
export const NUMBERING_MAX_SEQUENCE = '9223372036854775807';
export const NUMBERING_SYSTEM_PARAMETERS = [
  'tenantId',
  'ownerKey',
  'departmentId',
  'departmentCode',
  'departmentName',
  'username',
  'nickname',
  'tenantCode',
] as const;
