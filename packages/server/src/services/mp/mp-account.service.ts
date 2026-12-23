import { eq, and, or } from 'drizzle-orm';
import { requireFirstRow } from '../../lib/db-assert';
import { listRows } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { mpAccounts } from '../../db/schema';
import type { MpAccountRow } from '../../db/schema';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { formatTimestamps } from '../../lib/datetime';
import { tenantScope, currentCreateTenantId, exactTenantCondition } from '../../lib/tenant';
import { clearDefaultFlag } from '../../lib/default-flag';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { refreshMpAccessToken, clearMpAccessToken, WechatApiError } from '../../lib/wechat';
import type { DbExecutor } from '../../db/types';
import { isValidMpEncodingAesKey } from '@zenith/shared/mp';
import type { CreateMpAccountInput, UpdateMpAccountInput, mpAccountContract } from '@zenith/shared/mp';
import { SECRET_PLACEHOLDER } from '@zenith/shared/core';
import type { QueryOutputOf } from '@zenith/shared/core';

/** 列表 / 详情 / 写操作返回：appSecret / token / encodingAesKey 一律掩码（明文仅经 server-config 端点） */
export function mapMpAccountSafe(row: MpAccountRow) {
  return {
    id: row.id,
    name: row.name,
    account: row.account ?? null,
    appId: row.appId,
    appSecret: row.appSecret ? SECRET_PLACEHOLDER : '',
    token: row.token ? SECRET_PLACEHOLDER : '',
    encodingAesKey: row.encodingAesKey ? SECRET_PLACEHOLDER : null,
    encryptMode: row.encryptMode,
    type: row.type,
    qrCodeUrl: row.qrCodeUrl ?? null,
    isDefault: row.isDefault,
    autoCreateMember: row.autoCreateMember,
    contentCheckEnabled: row.contentCheckEnabled,
    status: row.status,
    remark: row.remark ?? null,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    ...formatTimestamps(row),
  };
}

/** 编辑回显：appSecret 留空（前端不传则后端保持原值） */
export function mapMpAccountForEdit(row: MpAccountRow) {
  return { ...mapMpAccountSafe(row), appSecret: '' };
}

export async function ensureMpAccountExists(id: number): Promise<MpAccountRow> {
  return requireFirstRow(
    db
      .select()
      .from(mpAccounts)
      .where(and(eq(mpAccounts.id, id), tenantScope(mpAccounts)))
      .limit(1),
    '公众号不存在',
  );
}

export async function listMpAccounts(q: QueryOutputOf<typeof mpAccountContract.list>) {
  const where = buildWhere(
    tenantScope(mpAccounts),
    keywordCondition(q.keyword, [mpAccounts.name, mpAccounts.account, mpAccounts.appId], 'ilike'),
    q.type ? eq(mpAccounts.type, q.type) : undefined,
    q.status ? eq(mpAccounts.status, q.status) : undefined,
  );
  return listRows({
    page: q.page,
    pageSize: q.pageSize,
    table: mpAccounts,
    where,
    orderBy: [mpAccounts.id],
    map: mapMpAccountSafe,
  });
}

export async function getMpAccount(id: number) {
  return mapMpAccountForEdit(await ensureMpAccountExists(id));
}

export async function getMpAccountBeforeAudit(id: number) {
  return mapMpAccountSafe(await ensureMpAccountExists(id));
}

export async function getMpAccountDefaultAudit(id: number) {
  const target = await ensureMpAccountExists(id);
  const tenantCond = exactTenantCondition(mpAccounts.tenantId, target.tenantId);
  const rows = await db
    .select()
    .from(mpAccounts)
    .where(and(tenantCond, or(eq(mpAccounts.isDefault, true), eq(mpAccounts.id, id))))
    .orderBy(mpAccounts.id);
  return {
    targetId: id,
    tenantId: target.tenantId,
    accounts: rows.map(mapMpAccountSafe),
  };
}

/** 取消同租户内其它默认公众号（保证默认唯一）。按目标账号的 tenantId 精确过滤，避免平台管理员无租户上下文时跨租户清除。 */
async function clearOtherDefaults(executor: DbExecutor, tenantId: number | null): Promise<void> {
  await clearDefaultFlag(
    executor,
    mpAccounts,
    and(eq(mpAccounts.isDefault, true), exactTenantCondition(mpAccounts.tenantId, tenantId)),
  );
}

/** 兼容/安全模式必须配有效的 EncodingAESKey（43 字符），否则回调解密必失败 */
export function assertMpEncryptConfig(encryptMode: string, encodingAesKey: string | null | undefined): void {
  if (encryptMode !== 'plaintext' && !isValidMpEncodingAesKey(encodingAesKey)) {
    throw new HTTPException(400, { message: '兼容/安全模式下 EncodingAESKey 必须为 43 字符' });
  }
}

export async function createMpAccount(data: CreateMpAccountInput) {
  assertMpEncryptConfig(data.encryptMode, data.encodingAesKey);
  try {
    return await db.transaction(async (tx) => {
      const tenantId = currentCreateTenantId();
      if (data.isDefault) await clearOtherDefaults(tx, tenantId);
      const [row] = await tx
        .insert(mpAccounts)
        .values({ ...data, tenantId })
        .returning();
      return mapMpAccountSafe(row);
    });
  } catch (err) {
    rethrowPgUniqueViolation(err, '该 AppID 已存在');
  }
}

export async function updateMpAccount(id: number, data: UpdateMpAccountInput) {
  const existing = await ensureMpAccountExists(id);
  const patch: Partial<typeof mpAccounts.$inferInsert> = { ...data };
  // 留空或掩码占位表示保持原值（掩码回写会把密钥覆盖成占位串，必须在此拦截）
  if (!data.appSecret || data.appSecret === SECRET_PLACEHOLDER) delete patch.appSecret;
  if (!data.token || data.token === SECRET_PLACEHOLDER) delete patch.token;
  if (!data.encodingAesKey || data.encodingAesKey === SECRET_PLACEHOLDER) delete patch.encodingAesKey;
  assertMpEncryptConfig(
    (patch.encryptMode ?? existing.encryptMode) as string,
    (patch.encodingAesKey ?? existing.encodingAesKey) as string | null | undefined,
  );
  // 无任何有效字段变更：直接返回，避免 Drizzle "No values to set"
  if (Object.keys(patch).length === 0) return mapMpAccountSafe(existing);
  try {
    const row = await db.transaction(async (tx) => {
      if (data.isDefault === true) await clearOtherDefaults(tx, existing.tenantId);
      const [updated] = await tx.update(mpAccounts).set(patch).where(eq(mpAccounts.id, id)).returning();
      return updated;
    });
    // 凭证可能变更，清除缓存的 access_token，下次按新配置重新获取
    await clearMpAccessToken(id);
    return mapMpAccountSafe(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '该 AppID 已存在');
  }
}

export async function deleteMpAccount(id: number) {
  await ensureMpAccountExists(id);
  await db.delete(mpAccounts).where(eq(mpAccounts.id, id));
  await clearMpAccessToken(id);
}

/** 服务器配置明文（独立权限 mp:account:token 守卫；供微信后台填配置与编辑回显） */
export async function getMpServerConfig(id: number) {
  const row = await ensureMpAccountExists(id);
  return {
    accountId: row.id,
    appId: row.appId,
    token: row.token,
    encodingAesKey: row.encodingAesKey ?? null,
    encryptMode: row.encryptMode,
  };
}

/** 设为默认公众号（同租户内唯一） */
export async function setMpAccountDefault(id: number) {
  const row = await ensureMpAccountExists(id);
  await db.transaction(async (tx) => {
    await clearOtherDefaults(tx, row.tenantId);
    await tx.update(mpAccounts).set({ isDefault: true }).where(eq(mpAccounts.id, id));
  });
  return mapMpAccountSafe({ ...row, isDefault: true });
}

/** 测试连接：用账号凭证向微信换取 access_token，验证 AppID/AppSecret 是否有效。 */
export async function testMpAccountConnection(id: number): Promise<{ success: boolean; message: string }> {
  const row = await ensureMpAccountExists(id);
  if (!row.appSecret) throw new HTTPException(400, { message: '请先配置 AppSecret' });
  try {
    await refreshMpAccessToken(row);
    return { success: true, message: '连接成功，access_token 已获取并缓存' };
  } catch (err) {
    if (err instanceof WechatApiError) throw new HTTPException(400, { message: err.message });
    throw new HTTPException(502, { message: '调用微信接口失败，请检查网络或稍后重试' });
  }
}

/**
 * 公开回调专用：按 id 查询公众号凭证（不做租户过滤）。用于网页授权 code 换取等需要 appSecret 的公开场景。
 */
export async function getMpAccountAuthCredential(
  id: number,
): Promise<Pick<MpAccountRow, 'id' | 'appId' | 'appSecret' | 'tenantId' | 'status'> | null> {
  const [row] = await db
    .select({
      id: mpAccounts.id,
      appId: mpAccounts.appId,
      appSecret: mpAccounts.appSecret,
      tenantId: mpAccounts.tenantId,
      status: mpAccounts.status,
    })
    .from(mpAccounts)
    .where(eq(mpAccounts.id, id))
    .limit(1);
  return row ?? null;
}
export async function getMpAccountForCallback(
  id: number,
): Promise<Pick<
  MpAccountRow,
  'id' | 'appId' | 'token' | 'encryptMode' | 'encodingAesKey' | 'tenantId' | 'status' | 'autoCreateMember'
> | null> {
  const [row] = await db
    .select({
      id: mpAccounts.id,
      appId: mpAccounts.appId,
      token: mpAccounts.token,
      encryptMode: mpAccounts.encryptMode,
      encodingAesKey: mpAccounts.encodingAesKey,
      tenantId: mpAccounts.tenantId,
      status: mpAccounts.status,
      autoCreateMember: mpAccounts.autoCreateMember,
    })
    .from(mpAccounts)
    .where(eq(mpAccounts.id, id))
    .limit(1);
  return row ?? null;
}
