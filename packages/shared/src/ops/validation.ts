import * as z from 'zod';
import { httpUrl, partialForUpdate } from '../core/validation';
import {
  APP_ARCHES,
  APP_KINDS,
  DB_ADMIN_MAINTENANCE_ACTIONS,
  DB_BACKUP_TYPES,
  DEPLOY_ENV_NAME_RE,
  DEPLOY_FORBIDDEN_ROOTS,
  DEPLOY_HEALTH_CHECK_TYPES,
  DEPLOY_RELEASE_NAME_RE,
  DEPLOY_RESTART_MODES,
  DEPLOY_SHARED_PATH_RE,
  DEPLOY_STRATEGIES,
  type DeployRestartMode,
  FIREWALL_DIRECTIONS,
  FIREWALL_PROTOCOLS,
  FIREWALL_RULE_TYPES,
  FS_ENTRY_TYPES,
  OPS_HOST_AUTH_TYPES,
  APP_CLIENT_REPORTABLE_EVENT_TYPES,
  APP_PLATFORMS,
  APP_RELEASE_CHANNELS,
  APP_SEMVER_RE,
  PROCESS_KILL_SIGNALS,
  PROCESS_PRIORITY_CLASSES,
  SSH_AUTH_TYPES,
  TERMINAL_RECORDING_EVENT_TYPES,
} from './constants';
import { entityStatusSchema } from '../core/api-schemas';

// ─── SSL 证书 ────────────────────────────────────────────────────────────────
export const generateSelfSignedCertSchema = z.object({
  name: z.string().min(1).max(128),
  domain: z.string().min(1).max(256),
  days: z.number().int().min(1).max(3650).default(365),
  country: z.string().length(2).default('CN').optional(),
  organization: z.string().max(64).optional(),
  outputDir: z.string().max(500).optional(),
});

export type GenerateSelfSignedCertInput = z.infer<typeof generateSelfSignedCertSchema>;

// ─── 进程管理 ────────────────────────────────────────────────────────────────
export const killProcessSchema = z.object({
  signal: z.enum(PROCESS_KILL_SIGNALS).default('SIGTERM'),
});

export const setProcessPrioritySchema = z.object({
  /** Nice value -20~19 for Linux/macOS */
  nice: z.number().int().min(-20).max(19).optional(),
  /** Priority class for Windows */
  priorityClass: z.enum(PROCESS_PRIORITY_CLASSES).optional(),
});

export type KillProcessInput = z.infer<typeof killProcessSchema>;

export type SetProcessPriorityInput = z.infer<typeof setProcessPrioritySchema>;

// ─── 防火墙 ──────────────────────────────────────────────────────────────────
export const addFirewallRuleSchema = z.object({
  type: z.enum(FIREWALL_RULE_TYPES),
  protocol: z.enum(FIREWALL_PROTOCOLS),
  port: z.string().max(20),
  from: z.string().max(100).default('any'),
  to: z.string().max(100).default('any'),
  direction: z.enum(FIREWALL_DIRECTIONS).default('in'),
  comment: z.string().max(200).optional(),
});

export type AddFirewallRuleInput = z.infer<typeof addFirewallRuleSchema>;

// ─── Nginx 站点 ──────────────────────────────────────────────────────────────
export const createNginxSiteSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9._-]+$/, '站点名只能包含字母、数字、点、横线和下划线'),
  serverName: z.string().min(1).max(200),
  listenPort: z.number().int().min(1).max(65535).default(80),
  root: z.string().max(500).optional(),
  proxyPass: z.string().max(500).optional(),
  sslEnabled: z.boolean().default(false),
  sslCertPath: z.string().max(500).optional(),
  sslKeyPath: z.string().max(500).optional(),
  extraConfig: z.string().max(10000).optional(),
});

export type CreateNginxSiteInput = z.infer<typeof createNginxSiteSchema>;

export const updateNginxSiteContentSchema = z.object({
  content: z.string().max(100000),
});

export type UpdateNginxSiteContentInput = z.infer<typeof updateNginxSiteContentSchema>;

// ─── SSH 配置（个人） ─────────────────────────────────────────────────────────
export const createSshProfileSchema = z.object({
  name: z.string().min(1).max(128),
  host: z.string().min(1).max(255),
  port: z.coerce.number().int().min(1).max(65535).default(22),
  username: z.string().min(1).max(128),
  authType: z.enum(SSH_AUTH_TYPES),
  password: z.string().max(512).nullable().optional(),
  keyPath: z.string().max(512).nullable().optional(),
  keyContent: z.string().max(16384).nullable().optional(),
  keyPassphrase: z.string().max(512).nullable().optional(),
  envVars: z.record(z.string(), z.string()).optional(),
  groupName: z.string().max(128).nullable().optional(),
  tags: z.array(z.string().max(32)).max(20).optional(),
  orderNum: z.coerce.number().int().optional(),
});

export const updateSshProfileSchema = partialForUpdate(createSshProfileSchema);

export type CreateSshProfileInput = z.infer<typeof createSshProfileSchema>;

export type UpdateSshProfileInput = z.infer<typeof updateSshProfileSchema>;

// ─── 终端录屏 ────────────────────────────────────────────────────────────────
/** 录屏事件：[timeOffset(秒), type, data] */
export const terminalRecordingEventSchema = z.tuple([z.number(), z.enum(TERMINAL_RECORDING_EVENT_TYPES), z.string()]);

export type TerminalRecordingEvent = z.infer<typeof terminalRecordingEventSchema>;

export const createTerminalRecordingSchema = z.object({
  title: z.string().max(256).default(''),
  shell: z.string().max(64).nullable().optional(),
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(500),
  duration: z.number().min(0),
  events: z.array(terminalRecordingEventSchema),
});

export type CreateTerminalRecordingInput = z.infer<typeof createTerminalRecordingSchema>;

// ─── 文件系统操作（宿主机 / SFTP / 远程主机共用） ───────────────────────────────
export const fsWriteTextSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  /** 读取时拿到的版本；不传表示强制覆盖 */
  baseEtag: z.string().optional(),
});

export type FsWriteTextInput = z.infer<typeof fsWriteTextSchema>;

export const fsCreateEntrySchema = z.object({
  path: z.string().min(1),
  type: z.enum(FS_ENTRY_TYPES),
});

export type FsCreateEntryInput = z.infer<typeof fsCreateEntrySchema>;

export const fsRenameSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
});

export type FsRenameInput = z.infer<typeof fsRenameSchema>;

export const fsChmodSchema = z.object({
  path: z.string().min(1),
  mode: z.number().int().min(0).max(0o7777),
});

export type FsChmodInput = z.infer<typeof fsChmodSchema>;

export const fsCompressSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
  destPath: z.string().min(1),
});

export type FsCompressInput = z.infer<typeof fsCompressSchema>;

export const fsExtractSchema = z.object({
  path: z.string().min(1),
  destPath: z.string().optional(),
});

export type FsExtractInput = z.infer<typeof fsExtractSchema>;

// ─── Docker ──────────────────────────────────────────────────────────────────
export const dockerPullImageSchema = z.object({
  repoTag: z.string().min(1),
});

export const dockerCreateNetworkSchema = z.object({
  name: z.string().min(1).max(128),
  driver: z.string().default('bridge'),
  internal: z.boolean().default(false),
});

export type DockerCreateNetworkInput = z.infer<typeof dockerCreateNetworkSchema>;

export const dockerCreateVolumeSchema = z.object({
  name: z.string().min(1).max(255),
  driver: z.string().default('local'),
});

export type DockerCreateVolumeInput = z.infer<typeof dockerCreateVolumeSchema>;

// ─── 网络诊断 ────────────────────────────────────────────────────────────────
export const networkPortCheckSchema = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
});

export type NetworkPortCheckInput = z.infer<typeof networkPortCheckSchema>;

export const networkHttpProbeSchema = z.object({
  url: z.url().max(2048),
});

// ─── 数据库管理 ──────────────────────────────────────────────────────────────
export const dbAdminSqlBodySchema = z.object({ sql: z.string().min(1, 'SQL 不能为空').max(50000) });

export const dbAdminExplainBodySchema = dbAdminSqlBodySchema.extend({ analyze: z.boolean().optional() });

export const dbAdminQueryBodySchema = dbAdminSqlBodySchema.extend({
  queryId: z.string().max(64).optional(),
  page: z.number().int().positive().optional(),
  pageSize: z.number().int().positive().max(1000).optional(),
});

export type DbAdminQueryInput = z.infer<typeof dbAdminQueryBodySchema>;

/** 导出 SQL 结果（CSV / JSON）：只需要语句本身 */
export const dbAdminExportQueryBodySchema = z.object({ sql: z.string() });

export const dbAdminCancelQuerySchema = z.object({ queryId: z.string().min(1).max(64) });

const dbAdminRowRecordSchema = z.record(z.string(), z.unknown());

export const dbAdminInsertRowSchema = z.object({ values: dbAdminRowRecordSchema });

export const dbAdminUpdateRowSchema = z.object({
  pk: dbAdminRowRecordSchema,
  changes: dbAdminRowRecordSchema,
  originals: dbAdminRowRecordSchema,
});

export const dbAdminDeleteRowSchema = z.object({
  pk: dbAdminRowRecordSchema,
  version: z.string().min(1).max(128),
});

export const dbAdminImportRowsSchema = z.object({ rows: z.array(dbAdminRowRecordSchema).max(100000) });

export const dbAdminBatchMutateSchema = z.object({
  inserts: z.array(dbAdminRowRecordSchema).max(500).optional(),
  updates: z.array(dbAdminUpdateRowSchema).max(500).optional(),
  deletes: z.array(dbAdminDeleteRowSchema).max(500).optional(),
});

export type DbAdminBatchMutateInput = z.infer<typeof dbAdminBatchMutateSchema>;

export const dbAdminMaintenanceActionSchema = z.object({ action: z.enum(DB_ADMIN_MAINTENANCE_ACTIONS) });

export const createDbBackupSchema = z.object({
  type: z.enum(DB_BACKUP_TYPES),
  name: z.string().min(1, '备份名称不能为空').max(128).optional(),
});

export type CreateDbBackupInput = z.infer<typeof createDbBackupSchema>;

// ─── SQL 收藏夹 ─────────────────────────────────────────────────────────────────
export const createDbQueryFavoriteSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(100),
  sql: z.string().min(1, 'SQL 不能为空'),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().max(50)).max(10).default([]),
});

export const updateDbQueryFavoriteSchema = partialForUpdate(createDbQueryFavoriteSchema);

export type CreateDbQueryFavoriteInput = z.infer<typeof createDbQueryFavoriteSchema>;

export type UpdateDbQueryFavoriteInput = z.infer<typeof updateDbQueryFavoriteSchema>;

// ─── 数据保留策略 ────────────────────────────────────────────────────────────
/** 保留天数上限 10 年，足够覆盖等保与审计留存要求 */
export const RETENTION_MAX_DAYS = 3650;

export const RETENTION_MIN_BATCH_SIZE = 100;

export const RETENTION_MAX_BATCH_SIZE = 50_000;

export const updateRetentionPolicySchema = z.object({
  enabled: z.boolean().optional(),
  retentionDays: z.number().int().min(0, '保留天数不能为负').max(RETENTION_MAX_DAYS).optional(),
  batchSize: z.number().int().min(RETENTION_MIN_BATCH_SIZE).max(RETENTION_MAX_BATCH_SIZE).optional(),
});

export type UpdateRetentionPolicyInput = z.infer<typeof updateRetentionPolicySchema>;

// ─── 应用版本管理（在线升级）──────────────────────────────────────────────────

const semverSchema = z.string().max(32).regex(APP_SEMVER_RE, '版本号须为 semver 格式，如 1.2.3');

export const createClientAppSchema = z.object({
  appKey: z
    .string()
    .min(1, 'appKey 不能为空')
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'appKey 仅允许小写字母、数字与连字符'),
  name: z.string().min(1, '名称不能为空').max(100),
  description: z.string().max(500).optional(),
  kind: z.enum(APP_KINDS).default('client'),
  status: entityStatusSchema.default('enabled'),
});

/** appKey 是客户端侧标识，创建后不可修改（改了会导致在网客户端失联）；kind 决定版本 / 制品语义，创建后不可切换 */
export const updateClientAppSchema = partialForUpdate(createClientAppSchema).omit({ appKey: true, kind: true });

export type CreateClientAppInput = z.infer<typeof createClientAppSchema>;
export type UpdateClientAppInput = z.infer<typeof updateClientAppSchema>;

export const createAppReleaseSchema = z.object({
  appId: z.number().int().positive(),
  channel: z.enum(APP_RELEASE_CHANNELS).default('stable'),
  version: semverSchema,
  notes: z.string().max(20000).optional(),
  mandatory: z.boolean().default(false),
  minVersion: semverSchema.nullable().optional(),
  rolloutPercent: z.number().int().min(0).max(100).default(100),
});

/** 所属应用创建后不可更换 */
export const updateAppReleaseSchema = partialForUpdate(createAppReleaseSchema).omit({ appId: true });

export type CreateAppReleaseInput = z.infer<typeof createAppReleaseSchema>;
export type UpdateAppReleaseInput = z.infer<typeof updateAppReleaseSchema>;

/** 调整灰度比例（发布后可单独调整，不走完整更新） */
export const setAppReleaseRolloutSchema = z.object({
  rolloutPercent: z.number().int().min(0).max(100),
});

export type SetAppReleaseRolloutInput = z.infer<typeof setAppReleaseRolloutSchema>;

/** 外链制品（iOS App Store / TestFlight 等）；文件制品走 multipart 上传 */
export const createExternalArtifactSchema = z.object({
  platform: z.enum(APP_PLATFORMS),
  arch: z.enum(APP_ARCHES).default('universal'),
  externalUrl: httpUrl('必须是合法的 http(s) URL').max(500),
  fileName: z.string().min(1, '显示名不能为空').max(255),
});

export type CreateExternalArtifactInput = z.infer<typeof createExternalArtifactSchema>;

/** 公开 check API 查询参数 */
export const checkAppUpdateQuerySchema = z.object({
  app: z.string().min(1).max(64),
  platform: z.enum(APP_PLATFORMS),
  arch: z.enum(APP_ARCHES).optional(),
  channel: z.enum(APP_RELEASE_CHANNELS).default('stable'),
  version: semverSchema,
  deviceId: z.string().max(64).optional(),
});

export type CheckAppUpdateQuery = z.infer<typeof checkAppUpdateQuerySchema>;

/** 公开安装回执上报（download / check 由服务端记录，不接受客户端上报） */
export const reportAppReleaseEventSchema = z.object({
  app: z.string().min(1).max(64),
  eventType: z.enum(APP_CLIENT_REPORTABLE_EVENT_TYPES),
  channel: z.enum(APP_RELEASE_CHANNELS).default('stable'),
  platform: z.enum(APP_PLATFORMS),
  arch: z.enum(APP_ARCHES).optional(),
  /** 目标版本（本次安装的版本） */
  version: semverSchema,
  deviceId: z.string().max(64).optional(),
});

export type ReportAppReleaseEventInput = z.infer<typeof reportAppReleaseEventSchema>;

/** 设备绑定推送（App 登录后上报;管理端与会员端共用同一 schema） */
export const bindPushDeviceSchema = z.object({
  app: z.string().min(1).max(64),
  deviceId: z.string().min(1).max(64),
  provider: z.enum(['jpush']).default('jpush'),
  registrationId: z.string().min(1, 'RegistrationID 不能为空').max(128),
  platform: z.enum(APP_PLATFORMS),
  arch: z.enum(APP_ARCHES).optional(),
  deviceModel: z.string().max(128).optional(),
  osVersion: z.string().max(64).optional(),
  appVersion: z.string().max(32).optional(),
  /** 用户在 App 设置里关闭推送时传 false（保留绑定但不投递） */
  pushEnabled: z.boolean().default(true),
});

export type BindPushDeviceInput = z.infer<typeof bindPushDeviceSchema>;

// ─── 运维主机（多主机管理）──────────────────────────────────────────────────────
export const createOpsHostSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  host: z
    .string()
    .min(1, '主机地址不能为空')
    .max(255)
    .regex(/^[a-zA-Z0-9._:-]+$/, '主机地址只允许字母、数字、点、冒号、下划线和连字符'),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().min(1, '用户名不能为空').max(64),
  authType: z.enum(OPS_HOST_AUTH_TYPES),
  /** 创建 / 更新时提交明文,服务端加密存储;更新时留空表示不修改 */
  password: z.string().max(512).optional(),
  keyContent: z.string().max(16384).optional(),
  keyPassphrase: z.string().max(512).optional(),
  enabled: z.boolean().default(true),
  remark: z.string().max(500).optional(),
});

export const updateOpsHostSchema = partialForUpdate(createOpsHostSchema);

export type CreateOpsHostInput = z.infer<typeof createOpsHostSchema>;

export type UpdateOpsHostInput = z.infer<typeof updateOpsHostSchema>;

// ─── 应用部署 ────────────────────────────────────────────────────────────────

/** 部署根目录：绝对路径、无 `..` 段、不落在系统目录内；release / shared / current 都在它下面 */
export const deployPathSchema = z
  .string()
  .min(2, '部署目录不能为空')
  .max(255)
  .regex(/^\/[^\0\s]*[^\0\s/]$/, '部署目录必须是不含空白、不以 / 结尾的绝对路径')
  .refine((p) => !p.split('/').includes('..'), '部署目录不能包含 ..')
  .refine(
    (p) => !DEPLOY_FORBIDDEN_ROOTS.some((root) => p === root || (root !== '/' && p.startsWith(`${root}/`))),
    '部署目录不能位于系统目录内',
  );

export const deployHealthCheckSchema = z
  .object({
    type: z.enum(DEPLOY_HEALTH_CHECK_TYPES).default('none'),
    /** http：在目标主机上 curl 的地址（可用 127.0.0.1） */
    url: httpUrl('必须是合法的 http(s) URL').max(500).nullable().optional(),
    /** tcp：本机端口 */
    port: z.number().int().min(1).max(65535).nullable().optional(),
    /** command：在 current/ 下执行，退出码 0 = 健康 */
    command: z.string().max(1000).nullable().optional(),
    timeoutSeconds: z.number().int().min(1).max(300).default(10),
    retries: z.number().int().min(0).max(60).default(10),
    intervalSeconds: z.number().int().min(1).max(60).default(3),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'http' && !v.url) ctx.addIssue({ code: 'custom', path: ['url'], message: 'HTTP 探活需要填写地址' });
    if (v.type === 'tcp' && !v.port) ctx.addIssue({ code: 'custom', path: ['port'], message: 'TCP 探活需要填写端口' });
    if (v.type === 'command' && !v.command?.trim())
      ctx.addIssue({ code: 'custom', path: ['command'], message: '自定义命令不能为空' });
  });

export type DeployHealthCheckInput = z.infer<typeof deployHealthCheckSchema>;

/** 钩子 / 重启脚本：在目标主机上以 bash 执行，工作目录为对应 release 目录；只存服务端，编辑需 system:deploy:manage */
export const deployScriptsSchema = z.object({
  beforeSwitch: z.string().max(8000).nullable().optional(),
  restart: z.string().max(8000).nullable().optional(),
});

export type DeployScriptsInput = z.infer<typeof deployScriptsSchema>;

export const deployEnvSchema = z
  .record(z.string().regex(DEPLOY_ENV_NAME_RE, '环境变量名须为大写字母 / 数字 / 下划线'), z.string().max(2000))
  .refine((env) => Object.keys(env).length <= 50, '环境变量最多 50 个');

const deployTargetBaseSchema = z.object({
  appId: z.number().int().positive(),
  name: z.string().min(1, '名称不能为空').max(64),
  description: z.string().max(500).optional(),
  hostIds: z
    .array(z.number().int().positive())
    .min(1, '至少选择一台主机')
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, '主机不能重复'),
  deployPath: deployPathSchema,
  sharedPaths: z.array(z.string().regex(DEPLOY_SHARED_PATH_RE, '共享路径须为相对路径且不含 ..')).max(20).default([]),
  keepReleases: z.number().int().min(1).max(50).default(5),
  restartMode: z.enum(DEPLOY_RESTART_MODES).default('systemd'),
  serviceName: z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9@._:-]+$/, 'systemd 单元名不合法')
    .nullable()
    .optional(),
  scripts: deployScriptsSchema.default({}),
  healthCheck: deployHealthCheckSchema.default({ type: 'none', timeoutSeconds: 10, retries: 10, intervalSeconds: 3 }),
  env: deployEnvSchema.default({}),
  autoRollback: z.boolean().default(true),
  strategy: z.enum(DEPLOY_STRATEGIES).default('rolling'),
  maxParallel: z.number().int().min(1).max(20).default(2),
  stopOnFailure: z.boolean().default(true),
  enabled: z.boolean().default(true),
  remark: z.string().max(500).optional(),
});

/** 重启方式与其配套字段的联动校验；更新接口是局部提交，由服务端合并后用同一函数校验 */
export function validateDeployRestartConfig(v: {
  restartMode: DeployRestartMode;
  serviceName?: string | null;
  scripts: { restart?: string | null };
}): string | null {
  if (v.restartMode === 'systemd' && !v.serviceName) return '请填写 systemd 单元名';
  if (v.restartMode === 'script' && !v.scripts.restart?.trim()) return '请填写重启脚本';
  return null;
}

export const createDeployTargetSchema = deployTargetBaseSchema.superRefine((v, ctx) => {
  const error = validateDeployRestartConfig(v);
  if (error)
    ctx.addIssue({ code: 'custom', path: [v.restartMode === 'systemd' ? 'serviceName' : 'scripts'], message: error });
});

/** 所属应用创建后不可更换 */
export const updateDeployTargetSchema = partialForUpdate(deployTargetBaseSchema).omit({ appId: true });

export type CreateDeployTargetInput = z.infer<typeof createDeployTargetSchema>;
export type UpdateDeployTargetInput = z.infer<typeof updateDeployTargetSchema>;

const deployHostIdsSchema = z
  .array(z.number().int().positive())
  .min(1)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, '主机不能重复')
  .optional()
  .describe('只对目标中的部分主机执行；缺省为目标的全部启用主机');

/**
 * 发起一次 run：
 * deploy = 把某个已发布版本的部署包推到目标；rollback = 各主机切回同名 release（同一次部署在所有主机上同名）；restart = 只重启
 */
export const createDeployRunSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('deploy'),
    targetId: z.number().int().positive(),
    releaseId: z.number().int().positive().describe('应用版本 ID（须为 published，且含 server 平台的部署包制品）'),
    artifactId: z.number().int().positive().optional().describe('版本下有多个 server 制品时指定；缺省取唯一的那个'),
    hostIds: deployHostIdsSchema,
    remark: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal('rollback'),
    targetId: z.number().int().positive(),
    releaseName: z.string().regex(DEPLOY_RELEASE_NAME_RE, 'release 名不合法'),
    hostIds: deployHostIdsSchema,
    remark: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal('restart'),
    targetId: z.number().int().positive(),
    hostIds: deployHostIdsSchema,
    remark: z.string().max(500).optional(),
  }),
]);

export type CreateDeployRunInput = z.infer<typeof createDeployRunSchema>;
