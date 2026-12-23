import {
  validateWorkflowConnectorConfig,
  workflowConnectorContract,
  workflowConnectorSchema,
} from '@zenith/shared/workflow';
/**
 * 流程连接器服务：统一外部集成注册中心（首期 http）。
 * - CRUD + 凭据 AES 加密落库 / 脱敏返回
 * - invokeConnector：运行时调用（http-client 重试/超时 + 熔断），供未来触发器/Webhook 节点复用
 * - testConnector：一键测试探测
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../../db';
import { workflowConnectors, workflowConnectorInvocations, smsConfigs, smsTemplates } from '../../db/schema';
import type { WorkflowConnectorRow } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { tenantCondition, currentCreateTenantId, inheritedTenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { formatDateTime } from '../../lib/datetime';
import { encryptField, decryptField } from '../../lib/encryption';
import { assertSafeWorkflowUrl, buildConnectorUrl, workflowHttp } from '../../lib/workflow-outbound';
import { markWorkflowExternalEffect } from '../../lib/workflow-jobs/external-effects';
import { currentWorkflowJobContext } from '../../lib/workflow-jobs/execution-context';
import { sendMail } from '../../lib/email';
import { sendSmsByProvider, renderTemplate } from '../../lib/sms-sender';
import {
  breakerAllow,
  breakerSuccess,
  breakerFailure,
  breakerState,
  breakerReset,
} from '../../lib/workflow-connector-breaker';
import { rateLimitAcquire, rateLimitReset } from '../../lib/workflow-connector-rate-limit';
import type {
  WorkflowConnector,
  WorkflowConnectorHttpConfig,
  WorkflowConnectorCredentials,
  WorkflowConnectorInvokeResult,
  TestWorkflowConnectorInput,
} from '@zenith/shared/workflow';
import { defineCrudService } from '../../lib/crud-service';
import { pickEntity } from '../../lib/entity-map';
import { HTTPException } from 'hono/http-exception';

// ─── 凭据编解码 ───────────────────────────────────────────────────────────────
function encodeCredentials(creds: WorkflowConnectorCredentials | undefined): string | null {
  if (!creds) return null;
  const clean = Object.fromEntries(Object.entries(creds).filter(([, v]) => v != null && v !== ''));
  if (Object.keys(clean).length === 0) return null;
  return encryptField(JSON.stringify(clean));
}
function decodeCredentials(enc: string | null): WorkflowConnectorCredentials {
  if (!enc) return {};
  const plain = decryptField(enc);
  if (!plain) return {};
  try {
    return JSON.parse(plain) as WorkflowConnectorCredentials;
  } catch {
    return {};
  }
}

// ─── 映射（脱敏，绝不回传凭据明文）──────────────────────────────────────────────
export async function mapConnector(row: WorkflowConnectorRow): Promise<WorkflowConnector> {
  return pickEntity(workflowConnectorSchema, row, {
    config: (row.config ?? {}) as Record<string, unknown>,
    hasCredentials: !!row.credentialsEncrypted,
    breakerState: await breakerState(row.id, row.circuitBreakerEnabled),
  });
}

// ─── CRUD ─────────────────────────────────────────────────────────────────────
/** HTTP 类连接器（http / webhook / IM 机器人）的基地址在保存时就要通过出站地址校验 */
const HTTP_CONNECTOR_TYPES = new Set<string>(['http', 'webhook', 'wecom', 'dingtalk', 'feishu']);

async function normalizeConnectorConfig(
  type: string,
  cfg: unknown,
  tenantId: number | null,
): Promise<Record<string, unknown>> {
  const parsed = validateWorkflowConnectorConfig(type, cfg);
  if (!parsed.success)
    throw new HTTPException(400, { message: parsed.error.issues.map((issue) => issue.message).join('；') });
  const config: Record<string, unknown> = parsed.data;
  if (HTTP_CONNECTOR_TYPES.has(type)) await assertSafeWorkflowUrl(String(config.baseUrl));
  if (type === 'sms') {
    const [template] = await db
      .select({ id: smsTemplates.id })
      .from(smsTemplates)
      .where(
        buildWhere(
          eq(smsTemplates.code, String(config.templateCode)),
          eq(smsTemplates.status, 'enabled'),
          inheritedTenantCondition(smsTemplates.tenantId, tenantId),
        ),
      )
      .limit(1);
    if (!template) throw new HTTPException(400, { message: '短信模板不存在、未启用或不属于当前租户' });
  }
  return config;
}

export const workflowConnectorService = defineCrudService(workflowConnectorContract, {
  table: workflowConnectors,
  map: mapConnector,
  notFound: '连接器不存在',
  unique: '连接器编码已存在',
  tenant: true,
  list: (query) => ({
    where: [
      query.type ? eq(workflowConnectors.type, query.type) : undefined,
      query.status ? eq(workflowConnectors.status, query.status) : undefined,
      keywordCondition(query.keyword, [workflowConnectors.name, workflowConnectors.code], 'ilike'),
    ],
    orderBy: [desc(workflowConnectors.id)],
  }),
  create: {
    before: async (input) => {
      input.config = await normalizeConnectorConfig(input.type ?? 'http', input.config ?? {}, currentCreateTenantId());
    },
    toRow: (input) => ({
      name: input.name,
      code: input.code,
      description: input.description ?? null,
      type: input.type ?? 'http',
      config: (input.config ?? {}) as Record<string, unknown>,
      credentialsEncrypted: HTTP_CONNECTOR_TYPES.has(input.type ?? 'http')
        ? encodeCredentials(input.credentials)
        : null,
      timeoutMs: input.timeoutMs ?? 10000,
      retryMax: input.retryMax ?? 0,
      circuitBreakerEnabled: input.circuitBreakerEnabled ?? true,
      failureThreshold: input.failureThreshold ?? 5,
      cooldownSec: input.cooldownSec ?? 60,
      rateLimitEnabled: input.rateLimitEnabled ?? false,
      rateLimitWindowSec: input.rateLimitWindowSec ?? 1,
      rateLimitMax: input.rateLimitMax ?? 0,
      status: input.status ?? 'enabled',
    }),
  },
  update: {
    before: async (input, existing) => {
      if (input.config !== undefined || input.type !== undefined || input.status === 'enabled') {
        const normalized = await normalizeConnectorConfig(
          input.type ?? existing.type,
          input.config ?? existing.config ?? {},
          existing.tenantId,
        );
        if (input.config !== undefined || input.type !== undefined) input.config = normalized;
      }
    },
    toRow: (input, existing) => {
      const patch: Partial<typeof workflowConnectors.$inferInsert> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.code !== undefined) patch.code = input.code;
      if (input.description !== undefined) patch.description = input.description ?? null;
      if (input.type !== undefined) patch.type = input.type;
      if (input.config !== undefined) patch.config = input.config as Record<string, unknown>;
      if (input.timeoutMs !== undefined) patch.timeoutMs = input.timeoutMs;
      if (input.retryMax !== undefined) patch.retryMax = input.retryMax;
      if (input.circuitBreakerEnabled !== undefined) patch.circuitBreakerEnabled = input.circuitBreakerEnabled;
      if (input.failureThreshold !== undefined) patch.failureThreshold = input.failureThreshold;
      if (input.cooldownSec !== undefined) patch.cooldownSec = input.cooldownSec;
      if (input.rateLimitEnabled !== undefined) patch.rateLimitEnabled = input.rateLimitEnabled;
      if (input.rateLimitWindowSec !== undefined) patch.rateLimitWindowSec = input.rateLimitWindowSec;
      if (input.rateLimitMax !== undefined) patch.rateLimitMax = input.rateLimitMax;
      if (input.status !== undefined) patch.status = input.status;
      if (!HTTP_CONNECTOR_TYPES.has(input.type ?? existing.type) || input.clearCredentials)
        patch.credentialsEncrypted = null;
      else if (input.credentials !== undefined) patch.credentialsEncrypted = encodeCredentials(input.credentials);
      return patch;
    },
  },
  remove: {
    after: async (existing) => {
      await breakerReset(existing.id);
      await rateLimitReset(existing.id);
    },
  },
});

export const {
  list: listWorkflowConnectors,
  ensure: ensureConnector,
  get: getWorkflowConnector,
  create: createWorkflowConnector,
  update: updateWorkflowConnector,
  remove: deleteWorkflowConnector,
} = workflowConnectorService;

// ─── 运行时调用 ───────────────────────────────────────────────────────────────
// URL 拼装见 lib/workflow-outbound.buildConnectorUrl：path 只能是相对路径或与 baseUrl 同源，
// 防止引用他人连接器的订阅 / 触发器把解密后的凭据带到任意主机
const buildUrl = buildConnectorUrl;

function buildHeaders(
  cfg: WorkflowConnectorHttpConfig,
  creds: WorkflowConnectorCredentials,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(cfg.headers ?? {}), ...(extra ?? {}) };
  switch (cfg.authType) {
    case 'bearer':
      if (creds.token) headers['Authorization'] = `Bearer ${creds.token}`;
      break;
    case 'basic':
      if (creds.username != null)
        headers['Authorization'] =
          `Basic ${Buffer.from(`${creds.username}:${creds.password ?? ''}`).toString('base64')}`;
      break;
    case 'apiKey':
      if (creds.apiKey) headers[cfg.apiKeyHeader || 'X-API-Key'] = creds.apiKey;
      break;
    default:
      break;
  }
  return headers;
}

export type ConnectorInvocationSource = 'test' | 'trigger' | 'external' | 'webhook' | 'manual';

export interface ConnectorInvokeOptions {
  path?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** IM 通知类型（wecom/dingtalk/feishu）的消息文本；缺省时回退 body */
  message?: string;
  /** 调用来源（审计/统计） */
  source?: ConnectorInvocationSource;
}

interface BuiltRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fail(error: string): WorkflowConnectorInvokeResult {
  return { ok: false, status: null, durationMs: 0, responseSnippet: null, error };
}

function extractMessage(opts: ConnectorInvokeOptions): string {
  if (opts.message != null) return opts.message;
  if (typeof opts.body === 'string') return opts.body;
  if (opts.body != null) {
    try {
      return JSON.stringify(opts.body);
    } catch {
      return String(opts.body);
    }
  }
  return '';
}

/** IM 机器人 adapter：把通用消息文本转成各平台的 webhook body（baseUrl=机器人 webhook 地址） */
function buildImRequest(connector: WorkflowConnectorRow, opts: ConnectorInvokeOptions): BuiltRequest {
  const cfg = (connector.config ?? {}) as WorkflowConnectorHttpConfig;
  const text = extractMessage(opts);
  let body: Record<string, unknown>;
  if (connector.type === 'wecom') body = { msgtype: 'markdown', markdown: { content: text } };
  else if (connector.type === 'dingtalk') body = { msgtype: 'markdown', markdown: { title: '工作流通知', text } };
  else body = { msg_type: 'text', content: { text } }; // feishu
  return {
    url: buildUrl(cfg.baseUrl, opts.path, { ...(cfg.query ?? {}), ...(opts.query ?? {}) }),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildHeaders(cfg, decodeCredentials(connector.credentialsEncrypted), opts.headers),
    },
    body,
  };
}

/** HTTP/Webhook adapter：套用鉴权/凭据 */
function buildHttpRequest(connector: WorkflowConnectorRow, opts: ConnectorInvokeOptions): BuiltRequest {
  const cfg = (connector.config ?? {}) as WorkflowConnectorHttpConfig;
  const creds = decodeCredentials(connector.credentialsEncrypted);
  const method = (opts.method ?? cfg.method ?? 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'DELETE' && opts.body != null;
  const headers = buildHeaders(cfg, creds, opts.headers);
  let body = hasBody ? opts.body : undefined;
  if (body != null && cfg.contentType === 'form') {
    if (typeof body === 'object' && !Array.isArray(body)) {
      body = new URLSearchParams(
        Object.entries(body).map(([key, value]) => [
          key,
          value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value),
        ]),
      ).toString();
    } else if (typeof body !== 'string') throw new Error('表单请求数据需为对象或编码后的字符串');
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  return {
    url: buildUrl(cfg.baseUrl, opts.path, { ...(cfg.query ?? {}), ...(opts.query ?? {}) }),
    method,
    headers,
    body,
  };
}

/** 写一条调用审计（best-effort，不影响主流程） */
async function recordInvocation(
  connector: WorkflowConnectorRow,
  url: string,
  result: WorkflowConnectorInvokeResult,
  source: ConnectorInvocationSource,
): Promise<void> {
  try {
    await db.insert(workflowConnectorInvocations).values({
      connectorId: connector.id,
      source,
      ok: result.ok,
      status: result.status ?? null,
      durationMs: result.durationMs,
      requestUrl: url ? url.slice(0, 1024) : null,
      error: result.error ? result.error.slice(0, 1024) : null,
      tenantId: connector.tenantId ?? null,
    });
  } catch {
    /* best-effort */
  }
}

/** 公共 HTTP 执行：超时/重试 + 熔断记账 + 调用审计 */
async function executeHttp(
  connector: WorkflowConnectorRow,
  req: BuiltRequest,
  cbCfg: { enabled: boolean; failureThreshold: number; cooldownSec: number },
  source: ConnectorInvocationSource,
): Promise<WorkflowConnectorInvokeResult> {
  const started = Date.now();
  let result: WorkflowConnectorInvokeResult;
  try {
    const resp = await workflowHttp(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body == null ? undefined : (req.body as Record<string, unknown>),
      timeout: connector.timeoutMs,
      retries: connector.retryMax,
    });
    const durationMs = Date.now() - started;
    const snippet = (await resp.text().catch(() => '')).slice(0, 2000);
    if (resp.ok) {
      await breakerSuccess(connector.id);
      result = { ok: true, status: resp.status, durationMs, responseSnippet: snippet || null, error: null };
    } else {
      await breakerFailure(connector.id, cbCfg);
      result = {
        ok: false,
        status: resp.status,
        durationMs,
        responseSnippet: snippet || null,
        error: `HTTP ${resp.status}`,
      };
    }
  } catch (err) {
    await breakerFailure(connector.id, cbCfg);
    result = {
      ok: false,
      status: null,
      durationMs: Date.now() - started,
      responseSnippet: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  await recordInvocation(connector, req.url, result, source);
  return result;
}

const RUNTIME_SUPPORTED = new Set<string>(['http', 'webhook', 'mock', 'wecom', 'dingtalk', 'feishu', 'email', 'sms']);

/** email 连接器 adapter：复用 lib/email.sendMail；收件人/主题取 config，正文取 message/body */
async function invokeEmail(
  connector: WorkflowConnectorRow,
  opts: ConnectorInvokeOptions,
): Promise<WorkflowConnectorInvokeResult> {
  const cfg = (connector.config ?? {}) as Record<string, unknown>;
  const to = (opts.headers?.to as string) || (cfg.to as string) || '';
  if (!to) return fail('email 连接器缺少收件人（config.to 或 headers.to）');
  const subject = (cfg.subject as string) || '工作流通知';
  const started = Date.now();
  try {
    currentWorkflowJobContext()?.signal.throwIfAborted();
    await markWorkflowExternalEffect('EMAIL', 'email');
    await sendMail(to, subject, extractMessage(opts) || subject);
    return { ok: true, status: 200, durationMs: Date.now() - started, responseSnippet: `已发送至 ${to}`, error: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      durationMs: Date.now() - started,
      responseSnippet: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** sms 连接器 adapter：用默认启用短信配置 + config.templateCode 模板，向 config.phone/headers.phone 发送 */
async function invokeSms(
  connector: WorkflowConnectorRow,
  opts: ConnectorInvokeOptions,
): Promise<WorkflowConnectorInvokeResult> {
  const cfg = (connector.config ?? {}) as Record<string, unknown>;
  const phone = (opts.headers?.phone as string) || (cfg.phone as string) || '';
  if (!phone) return fail('sms 连接器缺少手机号（config.phone 或 headers.phone）');
  const [tpl] = await db
    .select()
    .from(smsTemplates)
    .where(
      buildWhere(
        eq(smsTemplates.code, String(cfg.templateCode ?? '')),
        eq(smsTemplates.status, 'enabled'),
        inheritedTenantCondition(smsTemplates.tenantId, connector.tenantId),
      ),
    )
    .limit(1);
  if (!tpl) return fail(`短信模板不存在、未启用或不属于当前租户：${String(cfg.templateCode ?? '')}`);
  const [smsCfg] = await db
    .select()
    .from(smsConfigs)
    .where(
      buildWhere(
        eq(smsConfigs.status, 'enabled'),
        eq(smsConfigs.provider, tpl.provider),
        inheritedTenantCondition(smsConfigs.tenantId, connector.tenantId),
      ),
    )
    .orderBy(sql`${smsConfigs.tenantId} asc nulls last`, desc(smsConfigs.id))
    .limit(1);
  if (!smsCfg) return fail('所选模板没有可用的短信服务商配置');
  const vars = (opts.body && typeof opts.body === 'object' ? opts.body : {}) as Record<string, string>;
  const started = Date.now();
  currentWorkflowJobContext()?.signal.throwIfAborted();
  await markWorkflowExternalEffect('SMS', 'sms');
  const res = await sendSmsByProvider({
    config: smsCfg,
    template: tpl,
    phone,
    variables: vars,
    renderedContent: renderTemplate(tpl.content, vars),
  });
  return res.success
    ? { ok: true, status: 200, durationMs: Date.now() - started, responseSnippet: `已发送至 ${phone}`, error: null }
    : {
        ok: false,
        status: null,
        durationMs: Date.now() - started,
        responseSnippet: null,
        error: res.errorMsg ?? '短信发送失败',
      };
}

/**
 * 运行时调用连接器：按 type 选择 adapter（http/webhook 透传；wecom/dingtalk/feishu 通知；email/sms 通道），
 * 套用超时/重试 + 熔断保护 + 调用审计。供触发器/外部审批/事件 Webhook 节点统一复用。
 */
export async function invokeConnector(
  connector: WorkflowConnectorRow,
  opts: ConnectorInvokeOptions = {},
): Promise<WorkflowConnectorInvokeResult> {
  const source = opts.source ?? 'manual';
  if (connector.status !== 'enabled') {
    const r = fail('连接器已禁用');
    await recordInvocation(connector, '', r, source);
    return r;
  }
  if (!RUNTIME_SUPPORTED.has(connector.type)) {
    return fail(`连接器类型「${connector.type}」暂未支持运行时调用`);
  }
  if (connector.type === 'mock') {
    const scenario = String((connector.config as Record<string, unknown> | null)?.scenario ?? '');
    const started = Date.now();
    const result =
      scenario === 'echo'
        ? {
            ok: true,
            status: 200,
            durationMs: Date.now() - started,
            responseSnippet: JSON.stringify({ ok: true, scenario, body: opts.body ?? null }),
            error: null,
          }
        : fail(`未知 Mock 场景：${scenario || '未配置'}`);
    await recordInvocation(connector, `mock://${scenario}`, result, source);
    return result;
  }
  const cbCfg = {
    enabled: connector.circuitBreakerEnabled,
    failureThreshold: connector.failureThreshold,
    cooldownSec: connector.cooldownSec,
  };
  const gate = await breakerAllow(connector.id, cbCfg);
  if (!gate.allowed) {
    const r = fail('熔断已打开，快速失败');
    await recordInvocation(connector, '', r, source);
    return r;
  }
  const rl = await rateLimitAcquire(connector.id, {
    enabled: connector.rateLimitEnabled,
    windowSec: connector.rateLimitWindowSec,
    max: connector.rateLimitMax,
  });
  if (!rl.allowed) {
    const r = fail(`调用频率超限，请 ${rl.retryAfterSec}s 后重试`);
    await recordInvocation(connector, '', r, source);
    return r;
  }
  // email / sms 通道：不走 HTTP baseUrl
  if (connector.type === 'email' || connector.type === 'sms') {
    const r = connector.type === 'email' ? await invokeEmail(connector, opts) : await invokeSms(connector, opts);
    if (r.ok) await breakerSuccess(connector.id);
    else await breakerFailure(connector.id, cbCfg);
    await recordInvocation(connector, connector.type, r, source);
    return r;
  }
  const cfg = (connector.config ?? {}) as WorkflowConnectorHttpConfig;
  if (!cfg.baseUrl) {
    const r = fail('连接器未配置 baseUrl');
    await recordInvocation(connector, '', r, source);
    return r;
  }
  const isIm = connector.type === 'wecom' || connector.type === 'dingtalk' || connector.type === 'feishu';
  let req: BuiltRequest;
  try {
    req = isIm ? buildImRequest(connector, opts) : buildHttpRequest(connector, opts);
  } catch (err) {
    // 调用路径试图把请求改到 baseUrl 之外的主机（连带凭据）：按调用失败记账，不发请求
    const r = fail(err instanceof Error ? err.message : '连接器请求地址无效');
    await recordInvocation(connector, '', r, source);
    return r;
  }
  return executeHttp(connector, req, cbCfg, source);
}

/** 一键测试：对已存在连接器发一次探测请求。 */
export async function testWorkflowConnector(
  id: number,
  input: TestWorkflowConnectorInput,
): Promise<WorkflowConnectorInvokeResult> {
  const row = await ensureConnector(id);
  return invokeConnector(row, { path: input.path, method: input.method, body: input.body, source: 'test' });
}

/** 按 code 取连接器（供运行时业务桥接按 code 引用）。 */
export async function getConnectorRowByCode(code: string): Promise<WorkflowConnectorRow | null> {
  const [row] = await db
    .select()
    .from(workflowConnectors)
    .where(buildWhere(eq(workflowConnectors.code, code), tenantCondition(workflowConnectors, currentUser())))
    .limit(1);
  return row ?? null;
}

/**
 * 按 id 取连接器（运行时调用，无租户过滤、无需登录上下文）。
 * connectorId 来自流程定义快照，已在设计期按租户可见性约束，运行时直接信任。
 */
export async function getConnectorRowById(id: number): Promise<WorkflowConnectorRow | null> {
  const [row] = await db.select().from(workflowConnectors).where(eq(workflowConnectors.id, id)).limit(1);
  return row ?? null;
}

/** 连接器调用统计（按时间窗聚合：总数/成功/失败/成功率/平均耗时）。 */
export async function getConnectorStats(id: number, days = 7) {
  await ensureConnector(id); // 租户鉴权
  const since = new Date(Date.now() - Math.max(1, days) * 86400_000);
  const [r] = await db
    .select({
      total: sql<number>`count(*)::int`,
      success: sql<number>`count(*) filter (where ${workflowConnectorInvocations.ok})::int`,
      avgMs: sql<number>`coalesce(round(avg(${workflowConnectorInvocations.durationMs})), 0)::int`,
    })
    .from(workflowConnectorInvocations)
    .where(and(eq(workflowConnectorInvocations.connectorId, id), gte(workflowConnectorInvocations.createdAt, since)));
  const total = r?.total ?? 0;
  const success = r?.success ?? 0;
  return {
    connectorId: id,
    windowDays: days,
    total,
    success,
    failed: total - success,
    successRate: total ? Math.round((success / total) * 1000) / 1000 : 0,
    avgDurationMs: r?.avgMs ?? 0,
  };
}

/** 连接器最近调用记录。 */
export async function listConnectorInvocations(id: number, limit = 20) {
  await ensureConnector(id);
  const rows = await db
    .select()
    .from(workflowConnectorInvocations)
    .where(eq(workflowConnectorInvocations.connectorId, id))
    .orderBy(desc(workflowConnectorInvocations.id))
    .limit(Math.min(100, Math.max(1, limit)));
  return rows.map((row) => ({
    id: row.id,
    source: row.source,
    ok: row.ok,
    status: row.status ?? null,
    durationMs: row.durationMs,
    requestUrl: row.requestUrl ?? null,
    error: row.error ?? null,
    createdAt: formatDateTime(row.createdAt),
  }));
}
