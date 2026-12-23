import { eq, and } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { mpMenus } from '../../db/schema';
import type { MpMenuRow } from '../../db/schema';
import { tenantScope } from '../../lib/tenant';
import { ensureMpAccountExists } from './mp-account.service';
import { createWechatMenu, getWechatMenu, deleteWechatMenu, WechatApiError } from '../../lib/wechat';
import { mpMenuSchema, validateMpMenuButtons, type MpMenuButton, type MpMenu } from '@zenith/shared/mp';
import { isSandboxAccount } from '../../lib/wechat/sandbox';
import { pickEntity } from '../../lib/entity-map';

/** 父级菜单（含 sub_button）不得携带动作字段，保存时归一剔除，避免脏字段进微信侧 */
function normalizeMenuButtons(buttons: MpMenuButton[]): MpMenuButton[] {
  return buttons.map((b) => {
    if (b.sub_button && b.sub_button.length > 0) {
      return { name: b.name, sub_button: b.sub_button.map((s) => ({ ...s, sub_button: undefined })) };
    }
    return b;
  });
}

function assertMenuButtons(buttons: MpMenuButton[], requireComplete: boolean): void {
  const err = validateMpMenuButtons(buttons, requireComplete);
  if (err) throw new HTTPException(400, { message: err });
}

function mapWechatError(err: unknown): never {
  if (err instanceof WechatApiError) throw new HTTPException(400, { message: err.message });
  throw new HTTPException(502, { message: '调用微信接口失败，请检查网络或稍后重试' });
}

export function mapMpMenu(row: MpMenuRow): MpMenu {
  return pickEntity(mpMenuSchema, row, {
    buttons: (row.buttons ?? []) as MpMenuButton[],
  });
}

function emptyMenu(accountId: number): MpMenu {
  return { id: 0, accountId, buttons: [], status: 'draft', publishedAt: null, createdAt: '', updatedAt: '' };
}

export async function getMpMenu(accountId: number): Promise<MpMenu> {
  await ensureMpAccountExists(accountId);
  const [row] = await db
    .select()
    .from(mpMenus)
    .where(and(eq(mpMenus.accountId, accountId), tenantScope(mpMenus)))
    .limit(1);
  return row ? mapMpMenu(row) : emptyMenu(accountId);
}

export async function saveMpMenu(accountId: number, buttons: MpMenuButton[]): Promise<MpMenu> {
  const account = await ensureMpAccountExists(accountId);
  // 先校验原始结构（深度/类型），再归一化剔除父级动作字段，避免深层嵌套被静默拍平
  assertMenuButtons(buttons, false);
  const normalized = normalizeMenuButtons(buttons);
  const [row] = await db
    .insert(mpMenus)
    .values({ accountId, buttons: normalized, status: 'draft', tenantId: account.tenantId })
    .onConflictDoUpdate({ target: mpMenus.accountId, set: { buttons: normalized, status: 'draft', publishedAt: null } })
    .returning();
  return mapMpMenu(row);
}

export async function publishMpMenu(accountId: number): Promise<MpMenu> {
  const account = await ensureMpAccountExists(accountId);
  const current = await getMpMenu(accountId);
  if (!current.buttons || current.buttons.length === 0) {
    throw new HTTPException(400, { message: '菜单为空，无法发布' });
  }
  assertMenuButtons(current.buttons, true);
  try {
    await createWechatMenu(account, current.buttons);
  } catch (err) {
    mapWechatError(err);
  }
  const [row] = await db
    .update(mpMenus)
    .set({ status: 'published', publishedAt: new Date() })
    .where(eq(mpMenus.accountId, accountId))
    .returning();
  return mapMpMenu(row);
}

export async function pullMpMenu(accountId: number): Promise<MpMenu> {
  const account = await ensureMpAccountExists(accountId);
  let buttons: MpMenuButton[];
  try {
    buttons = await getWechatMenu(account);
  } catch (err) {
    return mapWechatError(err);
  }
  // 沙箱账号的 menu/get 恒为空，拉取会清空本地菜单且不可逆 —— 演示环境拦截并保留本地
  if (isSandboxAccount(account) && (!buttons || buttons.length === 0)) {
    const local = await getMpMenu(accountId);
    if (local.buttons && local.buttons.length > 0) {
      throw new HTTPException(400, { message: '演示环境无法拉取微信侧菜单，已保留本地菜单' });
    }
  }
  return saveMpMenu(accountId, buttons ?? []);
}

export async function deleteMpMenu(accountId: number): Promise<MpMenu> {
  const account = await ensureMpAccountExists(accountId);
  try {
    await deleteWechatMenu(account);
  } catch (err) {
    mapWechatError(err);
  }
  const [row] = await db
    .update(mpMenus)
    .set({ buttons: [], status: 'draft', publishedAt: null })
    .where(eq(mpMenus.accountId, accountId))
    .returning();
  return row ? mapMpMenu(row) : emptyMenu(accountId);
}
