import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 报表数据源 Service
 * CRUD + 连接配置规整/校验。
 * - api：远程 HTTP（url/method/headers），取数时统一走 http-client（防 SSRF）。
 * - sql：内置只读主库，取数时复用只读执行器。
 * - mysql/postgresql：外部数据库，凭据 AES-GCM 加密存储，取数走 report-external-db。
 */
import { requireRow } from '../../lib/db-assert';
import { buildListResult, emptyListResult } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db';
import { reportDatasources, reportDatasets } from '../../db/schema';
import { pageOffset } from '../../lib/pagination';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { encryptField, decryptField } from '../../lib/encryption';
import { invalidateExternalDatasourcePools, testExternalConnection } from '../../lib/report-external-db';
import { httpRequest } from '../../lib/http-client';
import { assertSafeOutboundHost, assertSafeOutboundUrl } from '../../lib/outbound-url';
import {
  ensureInternalReportDatabaseAccess,
  reportCreateTenantId,
  reportScopedWhere,
  reportTenantScope,
} from './report-access';
import { isSensitiveReportHeader, REPORT_SECRET_MASK } from './report-secrets';
import { currentUserOrNull } from '../../lib/context';
import { config as appConfig } from '../../config';
import { buildReportCopyName } from './report-copy-name';
import {
  ensureReportResourceAccess,
  listAccessibleReportResourceIds,
  accessibleReportResourceCondition,
} from './report-resource-acl.service';
import { defaultReportOwnerId, validateReportResourcePlacement } from './report-resource.service';
import { isExternalDbType, reportDatasourceContract } from '@zenith/shared/report';
import type { ReportDatasourceRow } from '../../db/schema';
import type {
  ReportDatasource,
  ReportDatasourceConfig,
  ReportDatasourceType,
  ReportExternalDbConfig,
  ReportApiDatasourceConfig,
  CreateReportDatasourceInput,
  UpdateReportDatasourceInput,
  ReportDatasourceTestInput,
  ReportLookupOption,
} from '@zenith/shared/report';

type DatasourceRowExt = ReportDatasourceRow & {
  folder?: { name: string } | null;
  owner?: { nickname: string | null; username: string } | null;
};

const DEFAULT_PORT: Record<string, number> = { mysql: 3306, postgresql: 5432, sqlserver: 1433 };
/** 读取展示：敏感 header 值脱敏为掩码 */
function maskApiHeaders(headers: Record<string, string> | null | undefined): Record<string, string> | null {
  if (!headers) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = isSensitiveReportHeader(k) && v ? REPORT_SECRET_MASK : v;
  return out;
}

/** 写入存储：敏感 header 值加密；若提交为掩码则沿用旧密文；非敏感保持明文 */
function encryptApiHeaders(
  headers: Record<string, string> | null | undefined,
  currentHeaders: Record<string, string> | null | undefined,
): Record<string, string> | null {
  if (!headers) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!isSensitiveReportHeader(k) || !v) {
      out[k] = v;
      continue;
    }
    if (v === REPORT_SECRET_MASK) {
      const prev = currentHeaders?.[k];
      if (prev) out[k] = prev; // 沿用旧密文
    } else {
      out[k] = encryptField(v) ?? v;
    }
  }
  return out;
}

/** 取数使用：敏感 header 值解密（密文→明文；非密文原样） */
export function resolveApiHeaders(
  headers: Record<string, string> | null | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = isSensitiveReportHeader(k) && v ? (decryptField(v) ?? v) : v;
  return out;
}

/** DTO 映射：外部库去 password（hasPassword 标记）；API 敏感 header 脱敏 */
export function mapDatasource(row: DatasourceRowExt): ReportDatasource {
  let config = (row.config ?? {}) as ReportDatasourceConfig;
  if (isExternalDbType(row.type)) {
    const c = config as ReportExternalDbConfig;
    config = {
      host: c.host,
      port: c.port,
      database: c.database,
      user: c.user,
      ssl: c.ssl,
      hasPassword: !!c.password,
      password: null,
    };
  } else if (row.type === 'api') {
    const c = config as ReportApiDatasourceConfig;
    config = { url: c.url, method: c.method, headers: maskApiHeaders(c.headers) };
  }
  return {
    id: row.id,
    ownerId: row.ownerId ?? null,
    ownerName: row.owner?.nickname || row.owner?.username || null,
    folderId: row.folderId ?? null,
    folderName: row.folder?.name ?? null,
    name: row.name,
    type: row.type,
    config,
    status: row.status,
    lastTestAt: formatNullableDateTime(row.lastTestAt),
    lastTestStatus: (row.lastTestStatus as ReportDatasource['lastTestStatus']) ?? null,
    lastTestLatencyMs: row.lastTestLatencyMs ?? null,
    lastTestError: row.lastTestError ?? null,
    consecutiveFailures: row.consecutiveFailures ?? 0,
    remark: row.remark ?? null,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    ...formatTimestamps(row),
  };
}

export async function updateDatasourceHealth(
  id: number,
  input: {
    ok: boolean;
    latencyMs?: number | null;
    error?: string | null;
  },
): Promise<void> {
  await db
    .update(reportDatasources)
    .set({
      lastTestAt: new Date(),
      lastTestStatus: input.ok ? 'success' : 'failed',
      lastTestLatencyMs: input.latencyMs == null ? null : Math.max(0, Math.round(input.latencyMs)),
      lastTestError: input.ok ? null : (input.error?.slice(0, 512) ?? '连接失败'),
      consecutiveFailures: input.ok ? 0 : sql`${reportDatasources.consecutiveFailures} + 1`,
    })
    .where(eq(reportDatasources.id, id));
}

export async function markDatasourceExecutionHealth(
  id: number,
  input: { success: boolean; latencyMs?: number | null; error?: string | null },
): Promise<void> {
  await updateDatasourceHealth(id, {
    ok: input.success,
    latencyMs: input.latencyMs ?? null,
    error: input.error ?? null,
  });
}

/**
 * 按 type 规整并校验连接配置；非法时抛 HTTPException(400)。
 * 外部库：明文 password 加密；未提供时保留 currentEncrypted。
 * API：敏感 header 加密；提交掩码时沿用旧密文。
 */
export function normalizeDatasourceConfig(
  type: ReportDatasourceType,
  config: Record<string, unknown> | null | undefined,
  currentConfig?: ReportDatasourceConfig | null,
): ReportDatasourceConfig {
  const cfg = (config ?? {}) as Record<string, unknown>;
  if (type === 'api') {
    const url = typeof cfg.url === 'string' ? cfg.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) {
      throw new HTTPException(400, { message: 'API 数据源需提供以 http:// 或 https:// 开头的 URL' });
    }
    const method = cfg.method === 'POST' ? 'POST' : 'GET';
    const rawHeaders =
      cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)
        ? (cfg.headers as Record<string, string>)
        : null;
    const currentHeaders = (currentConfig as ReportApiDatasourceConfig | undefined)?.headers ?? null;
    return { url, method, headers: encryptApiHeaders(rawHeaders, currentHeaders) };
  }
  if (isExternalDbType(type)) {
    const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
    const database = typeof cfg.database === 'string' ? cfg.database.trim() : '';
    const user = typeof cfg.user === 'string' ? cfg.user.trim() : '';
    if (!host || !database || !user) {
      throw new HTTPException(400, { message: '外部数据库需填写 host / database / user' });
    }
    const port = Number(cfg.port) || DEFAULT_PORT[type] || 3306;
    const rawPwd = typeof cfg.password === 'string' && cfg.password ? cfg.password : undefined;
    const currentEncryptedPassword = (currentConfig as ReportExternalDbConfig | undefined)?.password ?? null;
    // 新明文密码加密；未提供则沿用旧密文
    const password = rawPwd ? encryptField(rawPwd) : (currentEncryptedPassword ?? null);
    return { host, port, database, user, password, ssl: !!cfg.ssl };
  }
  if (type === 'static') {
    // 静态数据源仅作容器，数据放在数据集 content.data
    return {};
  }
  // sql：内置只读主库
  return { connection: 'internal' };
}

async function assertDatasourceTargetSafe(type: ReportDatasourceType, config: ReportDatasourceConfig): Promise<void> {
  if (type === 'api') {
    await assertSafeOutboundUrl((config as ReportApiDatasourceConfig).url, appConfig.report.outboundPrivateAllowlist);
  } else if (isExternalDbType(type)) {
    await assertSafeOutboundHost((config as ReportExternalDbConfig).host, appConfig.report.outboundPrivateAllowlist);
  }
}

export async function ensureDatasourceExists(id: number): Promise<ReportDatasourceRow> {
  const [rowOrUndefined] = await db
    .select()
    .from(reportDatasources)
    .where(reportScopedWhere(reportDatasources, eq(reportDatasources.id, id)))
    .limit(1);
  const row = requireRow(rowOrUndefined, '数据源不存在');
  if (currentUserOrNull()) await ensureReportResourceAccess('datasource', id, 'viewer');
  return row;
}

export function ensureDatasourceEnabled(row: Pick<ReportDatasourceRow, 'status'>): void {
  if (row.status !== 'enabled') {
    throw new HTTPException(400, { message: '数据源已停用' });
  }
}

export async function getDatasource(id: number): Promise<ReportDatasource> {
  await ensureDatasourceExists(id);
  const rowOrUndefined = await db.query.reportDatasources.findFirst({
    where: reportScopedWhere(reportDatasources, eq(reportDatasources.id, id)),
    with: {
      folder: { columns: { name: true } },
      owner: { columns: { nickname: true, username: true } },
    },
  });
  const row = requireRow(rowOrUndefined, '数据源不存在');
  return mapDatasource(row);
}

export async function listDatasources(query: QueryOutputOf<typeof reportDatasourceContract.list>) {
  const { page, pageSize, keyword, folderId, ownerId, type, status } = query;
  const tenantScope = reportTenantScope(reportDatasources);
  const visible = await accessibleReportResourceCondition('datasource', reportDatasources.id);
  if (visible === null) return emptyListResult(page, pageSize);
  const where = buildWhere(
    tenantScope,
    visible,
    folderId ? eq(reportDatasources.folderId, folderId) : undefined,
    ownerId ? eq(reportDatasources.ownerId, ownerId) : undefined,
    keywordCondition(keyword, [reportDatasources.name, reportDatasources.remark], 'ilike'),
    type ? eq(reportDatasources.type, type) : undefined,
    status ? eq(reportDatasources.status, status) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(reportDatasources, where),
    rows: () =>
      db.query.reportDatasources.findMany({
        where,
        with: {
          folder: { columns: { name: true } },
          owner: { columns: { nickname: true, username: true } },
        },
        orderBy: query.sortBy
          ? [
              sql`${query.sortOrder === 'asc' ? asc(reportDatasources[query.sortBy]) : desc(reportDatasources[query.sortBy])} nulls last`,
              desc(reportDatasources.id),
            ]
          : desc(reportDatasources.id),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      }),
    map: mapDatasource,
  });
}

export async function listDatasourceLookup(query: {
  keyword?: string;
  status?: 'enabled' | 'disabled';
  limit?: number;
}): Promise<ReportLookupOption[]> {
  const { keyword, status, limit = 20 } = query;
  const tenantScope = reportTenantScope(reportDatasources);
  const accessibleIds = await listAccessibleReportResourceIds('datasource');
  if (accessibleIds && accessibleIds.length === 0) return [];
  const where = buildWhere(
    tenantScope,
    accessibleIds ? inArray(reportDatasources.id, accessibleIds) : undefined,
    keywordCondition(keyword, [reportDatasources.name, reportDatasources.remark], 'ilike'),
    status ? eq(reportDatasources.status, status) : undefined,
  );
  const rows = await db
    .select({
      id: reportDatasources.id,
      name: reportDatasources.name,
      status: reportDatasources.status,
      type: reportDatasources.type,
    })
    .from(reportDatasources)
    .where(where)
    .orderBy(desc(reportDatasources.id))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map((row) => ({ id: row.id, name: row.name, status: row.status, type: row.type }));
}

export async function createDatasource(input: CreateReportDatasourceInput): Promise<ReportDatasource> {
  if (input.type === 'sql') ensureInternalReportDatabaseAccess();
  const config = normalizeDatasourceConfig(input.type, input.config);
  await assertDatasourceTargetSafe(input.type, config);
  const tenantId = reportCreateTenantId();
  const ownerId = input.ownerId ?? defaultReportOwnerId();
  await validateReportResourcePlacement('datasource', { ownerId, folderId: input.folderId, tenantId });
  try {
    const [row] = await db
      .insert(reportDatasources)
      .values({
        tenantId,
        ownerId,
        folderId: input.folderId ?? null,
        name: input.name,
        type: input.type,
        config,
        status: input.status ?? 'enabled',
        remark: input.remark,
      })
      .returning();
    return mapDatasource(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '数据源名称已存在');
    throw err;
  }
}

export async function updateDatasource(id: number, input: UpdateReportDatasourceInput): Promise<ReportDatasource> {
  await ensureReportResourceAccess('datasource', id, 'editor');
  const current = await ensureDatasourceExists(id);
  if (input.ownerId !== undefined && input.ownerId !== current.ownerId) {
    await ensureReportResourceAccess('datasource', id, 'owner');
  }
  const nextType = (input.type ?? current.type) as ReportDatasourceType;
  if (nextType === 'sql') ensureInternalReportDatabaseAccess();
  if (input.type && input.type !== current.type) {
    const used = await db.$count(reportDatasets, eq(reportDatasets.datasourceId, id));
    if (used > 0) throw new HTTPException(400, { message: '数据源已被数据集引用，不能修改数据源类型' });
  }
  const currentConfig = (current.config ?? null) as ReportDatasourceConfig | null;
  // 改了 type 或传了 config 时重新规整配置
  const config =
    input.config !== undefined || input.type !== undefined
      ? normalizeDatasourceConfig(nextType, (input.config ?? current.config) as Record<string, unknown>, currentConfig)
      : undefined;
  await assertDatasourceTargetSafe(nextType, config ?? currentConfig ?? {});
  await validateReportResourcePlacement('datasource', {
    ownerId: input.ownerId,
    folderId: input.folderId,
    tenantId: current.tenantId ?? null,
  });
  try {
    if (isExternalDbType(current.type)) {
      await invalidateExternalDatasourcePools(
        current.type,
        current.config as ReportExternalDbConfig | null | undefined,
      );
    }
    if (config && isExternalDbType(nextType)) {
      await invalidateExternalDatasourcePools(nextType, config as ReportExternalDbConfig);
    }
    const [rowOrUndefined] = await db
      .update(reportDatasources)
      .set({
        ownerId: input.ownerId,
        folderId: input.folderId,
        name: input.name,
        type: input.type,
        config,
        status: input.status,
        remark: input.remark,
      })
      .where(eq(reportDatasources.id, id))
      .returning();
    const row = requireRow(rowOrUndefined, '数据源不存在');
    return mapDatasource(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '数据源名称已存在');
    throw err;
  }
}

export async function deleteDatasource(id: number): Promise<void> {
  await ensureReportResourceAccess('datasource', id, 'owner');
  await ensureDatasourceExists(id);
  const used = await db.$count(reportDatasets, eq(reportDatasets.datasourceId, id));
  if (used > 0) throw new HTTPException(400, { message: `该数据源被 ${used} 个数据集引用，无法删除` });
  await db.delete(reportDatasources).where(eq(reportDatasources.id, id));
}

export async function batchSetDatasourceStatus(ids: number[], status: 'enabled' | 'disabled'): Promise<number> {
  if (ids.length === 0) return 0;
  const accessible = await listAccessibleReportResourceIds('datasource', 'editor');
  const allowedIds = accessible ? ids.filter((id) => accessible.includes(id)) : ids;
  if (allowedIds.length === 0) return 0;
  const result = await db
    .update(reportDatasources)
    .set({ status })
    .where(reportScopedWhere(reportDatasources, inArray(reportDatasources.id, allowedIds)))
    .returning({ id: reportDatasources.id });
  return result.length;
}

export async function cloneDatasource(id: number, input?: { name?: string | null }): Promise<ReportDatasource> {
  await ensureReportResourceAccess('datasource', id, 'editor');
  const current = await ensureDatasourceExists(id);
  const ownerId = defaultReportOwnerId();
  await validateReportResourcePlacement('datasource', {
    ownerId,
    folderId: current.folderId,
    tenantId: current.tenantId ?? reportCreateTenantId(),
  });
  const rows = await db
    .select({ name: reportDatasources.name })
    .from(reportDatasources)
    .where(reportTenantScope(reportDatasources));
  const name = input?.name?.trim() || buildReportCopyName(current.name, new Set(rows.map((row) => row.name)));
  try {
    const [row] = await db
      .insert(reportDatasources)
      .values({
        tenantId: current.tenantId ?? reportCreateTenantId(),
        ownerId,
        folderId: current.folderId ?? null,
        name,
        type: current.type,
        config: (current.config ?? {}) as ReportDatasourceConfig,
        status: current.status,
        remark: current.remark ?? null,
        lastTestAt: null,
        lastTestStatus: 'unknown',
        lastTestLatencyMs: null,
        lastTestError: null,
        consecutiveFailures: 0,
      })
      .returning();
    return mapDatasource(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '复制后的数据源名称已存在，请修改后重试');
    throw err;
  }
}

/**
 * 测试外部数据库连接。
 * - 已存在数据源（id）：用库内密文凭据测试，前端无需重发密码。
 * - 新建表单试连：用入参 config（明文 password 临时加密后测试）。
 */
const TESTABLE_TYPE_MESSAGE = '仅外部数据库（MySQL / PostgreSQL / SQL Server）与 API 数据源支持连接测试';

function isTestableType(type: ReportDatasourceType | undefined): type is 'mysql' | 'postgresql' | 'sqlserver' | 'api' {
  return type === 'api' || (!!type && isExternalDbType(type));
}

/** API 数据源连通性测试：走统一 http-client（防 SSRF），返回状态与耗时 */
async function testApiConnection(
  cfg: ReportApiDatasourceConfig,
): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  const started = Date.now();
  try {
    const res = await httpRequest(cfg.url, {
      method: cfg.method === 'POST' ? 'POST' : 'GET',
      headers: resolveApiHeaders(cfg.headers),
      timeout: 10_000,
      ssrfProtection: true,
      ssrfAllowlist: appConfig.report.outboundPrivateAllowlist,
      httpLog: { level: 'off' },
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ok: false, message: `目标返回状态 ${res.status}`, latencyMs };
    return { ok: true, message: '连接成功', latencyMs };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '请求失败，请检查 URL 与网络',
      latencyMs: Date.now() - started,
    };
  }
}

export async function testDatasource(
  input: ReportDatasourceTestInput,
): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  let type = input.type;
  let testType: 'mysql' | 'postgresql' | 'sqlserver' | 'api';
  let cfg: ReportDatasourceConfig;
  let datasourceId: number | null = null;
  if (input.id) {
    await ensureReportResourceAccess('datasource', input.id, 'editor');
    const row = await ensureDatasourceExists(input.id);
    datasourceId = row.id;
    type ??= row.type;
    if (!isTestableType(type)) {
      return { ok: false, message: TESTABLE_TYPE_MESSAGE };
    }
    testType = type;
    const stored = row.config as ReportDatasourceConfig;
    const draft = { ...(stored as Record<string, unknown>), ...(input.config ?? {}) };
    if (isExternalDbType(testType)) {
      const newPwd = input.config && typeof input.config.password === 'string' ? input.config.password : '';
      if (!newPwd) delete draft.password;
    }
    cfg = normalizeDatasourceConfig(testType, draft, stored);
  } else {
    if (!isTestableType(type)) {
      return { ok: false, message: TESTABLE_TYPE_MESSAGE };
    }
    testType = type;
    cfg = normalizeDatasourceConfig(testType, input.config ?? {});
  }
  await assertDatasourceTargetSafe(testType, cfg);
  let result: { ok: boolean; message: string; latencyMs?: number };
  if (testType === 'api') {
    result = await testApiConnection(cfg as ReportApiDatasourceConfig);
  } else {
    await invalidateExternalDatasourcePools(testType, cfg as ReportExternalDbConfig);
    result = await testExternalConnection(testType, cfg as ReportExternalDbConfig);
  }
  if (datasourceId) {
    await updateDatasourceHealth(datasourceId, {
      ok: result.ok,
      latencyMs: result.latencyMs ?? null,
      error: result.ok ? null : result.message,
    });
  }
  return result;
}
