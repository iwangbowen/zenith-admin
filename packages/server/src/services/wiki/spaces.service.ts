import { listOrderBy } from '../../lib/list-order';
import { HTTPException } from 'hono/http-exception';
import { asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  wikiSpaceSchema,
  type CreateWikiSpaceInput,
  type SaveWikiSpaceMembersInput,
  type UpdateWikiSpaceInput,
  type WikiSpaceMemberRole,
} from '@zenith/shared/wiki';
import { wikiSpaceContract } from '@zenith/shared/wiki';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import { users, wikiDocs, wikiSpaceMembers, wikiSpaces, type WikiSpaceRow } from '../../db/schema';
import { currentUser, isSuperAdmin } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { listRows } from '../../lib/list-query';
import { getCreateTenantId, tenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { pickEntity } from '../../lib/entity-map';
import { requireTenantUser } from '../../lib/user-nicknames';
import { getSettings } from '../../lib/settings';
import { removeWikiSpaceAiCopies, syncWikiSpacePublishedDocs } from './ai-sync.service';

// ─── 角色等级 ─────────────────────────────────────────────────────────────────

const ROLE_RANK: Record<WikiSpaceMemberRole, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

export function mapWikiSpace(row: WikiSpaceRow) {
  return pickEntity(wikiSpaceSchema, row);
}

type WikiSpaceListFilter = Omit<QueryOutputOf<typeof wikiSpaceContract.list>, 'page' | 'pageSize'>;

interface WikiSpaceWhereInput extends WikiSpaceListFilter {
  id?: number;
}

function buildWikiSpaceWhere(q: WikiSpaceWhereInput) {
  return buildWhere(
    q.id !== undefined ? eq(wikiSpaces.id, q.id) : undefined,
    keywordCondition(q.keyword, [wikiSpaces.name, wikiSpaces.description]),
    q.visibility ? eq(wikiSpaces.visibility, q.visibility) : undefined,
    q.status ? eq(wikiSpaces.status, q.status) : undefined,
    tenantCondition(wikiSpaces, currentUser()),
  );
}

// ─── 管理端：空间 CRUD ────────────────────────────────────────────────────────

export async function listWikiSpaces(q: QueryOutputOf<typeof wikiSpaceContract.list>) {
  const { page, pageSize } = q;
  // 管理列表同样只枚举可达空间：公开空间 ∪ 本人成员空间（超管除外），
  // 防止仅持 space:list 的同租户用户枚举私有空间的名称与成员/文档计数
  const memberSpaceIds = db
    .select({ id: wikiSpaceMembers.spaceId })
    .from(wikiSpaceMembers)
    .where(eq(wikiSpaceMembers.userId, currentUser().userId));
  const where = buildWhere(
    buildWikiSpaceWhere(q),
    isSuperAdmin() ? undefined : or(eq(wikiSpaces.visibility, 'public'), inArray(wikiSpaces.id, memberSpaceIds)),
  );

  const { list: rows, total } = await listRows({
    page,
    pageSize,
    table: wikiSpaces,
    where,
    orderBy: listOrderBy(q.sortBy ? wikiSpaces[q.sortBy] : undefined, q.sortOrder, [
      asc(wikiSpaces.sort),
      asc(wikiSpaces.id),
    ]),
  });

  const ids = rows.map((r) => r.id);
  const memberships = ids.length
    ? await db
        .select({ spaceId: wikiSpaceMembers.spaceId, role: wikiSpaceMembers.role })
        .from(wikiSpaceMembers)
        .where(buildWhere(inArray(wikiSpaceMembers.spaceId, ids), eq(wikiSpaceMembers.userId, currentUser().userId)))
    : [];
  const roleMap = new Map(memberships.map((m) => [m.spaceId, m.role]));
  const [memberCounts, docCounts] = await Promise.all([
    ids.length
      ? db
          .select({ spaceId: wikiSpaceMembers.spaceId, count: sql<number>`count(*)::int` })
          .from(wikiSpaceMembers)
          .where(inArray(wikiSpaceMembers.spaceId, ids))
          .groupBy(wikiSpaceMembers.spaceId)
      : Promise.resolve([]),
    ids.length
      ? db
          .select({ spaceId: wikiDocs.spaceId, count: sql<number>`count(*)::int` })
          .from(wikiDocs)
          .where(buildWhere(inArray(wikiDocs.spaceId, ids), sql`${wikiDocs.deletedAt} is null`))
          .groupBy(wikiDocs.spaceId)
      : Promise.resolve([]),
  ]);
  const memberMap = new Map(memberCounts.map((r) => [r.spaceId, r.count]));
  const docMap = new Map(docCounts.map((r) => [r.spaceId, r.count]));

  return {
    list: rows.map((r) => ({
      ...mapWikiSpace(r),
      memberCount: memberMap.get(r.id) ?? 0,
      docCount: docMap.get(r.id) ?? 0,
      myRole: isSuperAdmin()
        ? ('owner' as const)
        : (roleMap.get(r.id) ?? (r.visibility === 'public' ? ('viewer' as const) : null)),
    })),
    total,
    page,
    pageSize,
  };
}

export async function ensureWikiSpaceExists(id: number) {
  return requireFirstRow(db.select().from(wikiSpaces).where(buildWikiSpaceWhere({ id })).limit(1), '知识空间不存在');
}

export async function getWikiSpace(id: number) {
  const row = await ensureWikiSpaceExists(id);
  // 管理详情口径：停用空间仍可由其成员查看以便恢复启用（成员阅读口径另走默认拒绝停用）；
  // 停用公开空间的非成员不给详情（allowDisabled 只对真实成员生效）
  const myRole = await getMySpaceRole(id, { allowDisabled: true });
  if (!myRole) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });
  if (row.status !== 'enabled' && !isSuperAdmin() && myRole === 'viewer') {
    const [membership] = await db
      .select({ userId: wikiSpaceMembers.userId })
      .from(wikiSpaceMembers)
      .where(buildWhere(eq(wikiSpaceMembers.spaceId, id), eq(wikiSpaceMembers.userId, currentUser().userId)))
      .limit(1);
    if (!membership) throw new HTTPException(403, { message: '知识空间已停用' });
  }
  return { ...mapWikiSpace(row), myRole };
}

export async function createWikiSpace(data: CreateWikiSpaceInput) {
  // 可见性缺省时按全局设置 defaultVisibility 兜底（schema 不再硬编码 public）
  const { defaultVisibility } = await getSettings('wiki');
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(wikiSpaces)
      .values({
        ...data,
        visibility: data.visibility ?? defaultVisibility,
        tenantId: getCreateTenantId(currentUser()),
      })
      .returning();
    // 创建人自动成为空间负责人
    await tx.insert(wikiSpaceMembers).values({ spaceId: created.id, userId: currentUser().userId, role: 'owner' });
    return created;
  });
  return mapWikiSpace(row);
}

export async function updateWikiSpace(id: number, data: UpdateWikiSpaceInput) {
  await ensureSpaceRole(id, 'admin', { allowDisabled: true });
  const before = await ensureWikiSpaceExists(id);
  const [row] = await db.update(wikiSpaces).set(data).where(buildWikiSpaceWhere({ id })).returning();
  const updated = mapWikiSpace(requireRow(row, '知识空间不存在'));
  // AI 副本生命周期随空间开关变化即时收敛（每日对账兜底）
  const deactivated =
    (before.aiSyncEnabled && data.aiSyncEnabled === false) ||
    (before.status === 'enabled' && data.status === 'disabled') ||
    (before.visibility === 'public' && data.visibility === 'private');
  const activated =
    (before.status === 'disabled' && data.status === 'enabled') ||
    (!before.aiSyncEnabled && data.aiSyncEnabled === true) ||
    (before.visibility === 'private' && data.visibility === 'public');
  if (deactivated) await removeWikiSpaceAiCopies(id);
  else if (activated && updated.status === 'enabled') await syncWikiSpacePublishedDocs(id);
  return updated;
}

export async function deleteWikiSpace(id: number) {
  await ensureSpaceRole(id, 'owner', { allowDisabled: true });
  const docCount = await db.$count(wikiDocs, eq(wikiDocs.spaceId, id));
  if (docCount > 0)
    throw new HTTPException(400, { message: `空间下仍有 ${docCount} 篇文档（含回收站），请先清空后再删除` });
  await db.delete(wikiSpaces).where(buildWikiSpaceWhere({ id }));
}

// ─── 空间成员 ─────────────────────────────────────────────────────────────────

/** 成员名单裸查询（无权限门）：仅供已通过写权限校验的审计快照在写前/写后复用，避免「写已提交、后快照 403」 */
async function queryWikiSpaceMembers(spaceId: number) {
  await ensureWikiSpaceExists(spaceId);
  const rows = await db
    .select({
      spaceId: wikiSpaceMembers.spaceId,
      userId: wikiSpaceMembers.userId,
      role: wikiSpaceMembers.role,
      username: users.username,
      nickname: users.nickname,
      createdAt: wikiSpaceMembers.createdAt,
    })
    .from(wikiSpaceMembers)
    .leftJoin(users, eq(wikiSpaceMembers.userId, users.id))
    .where(eq(wikiSpaceMembers.spaceId, spaceId))
    .orderBy(asc(wikiSpaceMembers.userId));
  return rows.map((r) => ({
    spaceId: r.spaceId,
    userId: r.userId,
    role: r.role,
    username: r.username ?? undefined,
    nickname: r.nickname ?? null,
    createdAt: formatDateTime(r.createdAt),
  }));
}

export async function listWikiSpaceMembers(spaceId: number) {
  // 成员名单含用户名与角色，仅空间管理员及以上可见（停用空间的管理口径同样放行）
  await ensureSpaceRole(spaceId, 'admin', { allowDisabled: true });
  return queryWikiSpaceMembers(spaceId);
}

/** 先删后插，原子性替换空间成员 */
async function setWikiSpaceMembers(
  executor: DbExecutor,
  spaceId: number,
  members: SaveWikiSpaceMembersInput['members'],
) {
  await executor.delete(wikiSpaceMembers).where(eq(wikiSpaceMembers.spaceId, spaceId));
  if (members.length > 0) {
    await executor.insert(wikiSpaceMembers).values(members.map((m) => ({ spaceId, userId: m.userId, role: m.role })));
  }
}

export async function saveWikiSpaceMembers(spaceId: number, data: SaveWikiSpaceMembersInput) {
  const space = await ensureWikiSpaceExists(spaceId);
  await ensureSpaceRole(spaceId, 'admin', { allowDisabled: true });
  if (!data.members.some((m) => m.role === 'owner')) {
    throw new HTTPException(400, { message: '空间至少需要一名负责人' });
  }
  const memberIds = data.members.map((m) => m.userId);
  if (new Set(memberIds).size !== memberIds.length) {
    throw new HTTPException(400, { message: '成员列表存在重复用户' });
  }
  // 目标用户锚定空间租户校验：新增成员须启用，已有成员允许保留其停用态（避免全量替换误踢存量成员）
  const existingMembers = await db
    .select({ userId: wikiSpaceMembers.userId })
    .from(wikiSpaceMembers)
    .where(eq(wikiSpaceMembers.spaceId, spaceId));
  const existingIds = new Set(existingMembers.map((m) => m.userId));
  await Promise.all(
    memberIds.map((userId) =>
      requireTenantUser(userId, '指定的成员用户不存在', {
        enabledOnly: !existingIds.has(userId),
        tenantId: space.tenantId ?? null,
      }),
    ),
  );
  const incomingOwners = new Set(data.members.filter((m) => m.role === 'owner').map((m) => m.userId));
  await db.transaction(async (tx) => {
    // 锁空间行后在事务内复核操作者角色与负责人集合，判定与写入串行一致（防并发替换覆盖负责人）
    await tx.select({ id: wikiSpaces.id }).from(wikiSpaces).where(eq(wikiSpaces.id, spaceId)).for('update');
    const currentMembers = await tx
      .select({ userId: wikiSpaceMembers.userId, role: wikiSpaceMembers.role })
      .from(wikiSpaceMembers)
      .where(eq(wikiSpaceMembers.spaceId, spaceId));
    const actorMe = currentUser().userId;
    const actorRole = isSuperAdmin() ? 'owner' : currentMembers.find((m) => m.userId === actorMe)?.role;
    if (!actorRole || ROLE_RANK[actorRole] < ROLE_RANK.admin) {
      throw new HTTPException(403, { message: '没有该知识空间的操作权限' });
    }
    const currentOwners = new Set(currentMembers.filter((m) => m.role === 'owner').map((m) => m.userId));
    const ownerChanged =
      currentOwners.size !== incomingOwners.size || [...incomingOwners].some((userId) => !currentOwners.has(userId));
    // 历史零负责人空间放行 admin+ 修复（payload 已保证至少一名 owner）；有主空间仅现任负责人可变更负责人集合
    if (ownerChanged && currentOwners.size > 0 && actorRole !== 'owner' && !isSuperAdmin()) {
      throw new HTTPException(403, { message: '只有空间负责人可以变更空间负责人' });
    }
    await setWikiSpaceMembers(tx, spaceId, data.members);
  });
}

/**
 * 可 @ 提及用户：当前用户须可访问该空间；私有空间仅成员，公开（启用）空间为同租户启用用户；
 * 只返回 id + 展示名（昵称回退用户名），不依赖全量用户目录权限。
 */
export async function listMentionableWikiUsers(spaceId: number) {
  const role = await getMySpaceRole(spaceId);
  if (!role) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });
  const space = await ensureWikiSpaceExists(spaceId);
  const rows =
    space.visibility === 'public'
      ? await db
          .select({ id: users.id, nickname: users.nickname, username: users.username })
          .from(users)
          .where(buildWhere(eq(users.status, 'enabled'), tenantCondition(users, currentUser())))
          .orderBy(asc(users.id))
          // 公开空间候选集兜底上限：避免万级租户每次打开文档拉全量用户（前端远程过滤为后续优化）
          .limit(500)
      : await db
          .select({ id: users.id, nickname: users.nickname, username: users.username })
          .from(wikiSpaceMembers)
          .innerJoin(users, eq(wikiSpaceMembers.userId, users.id))
          .where(
            buildWhere(
              eq(wikiSpaceMembers.spaceId, spaceId),
              eq(users.status, 'enabled'),
              tenantCondition(users, currentUser()),
            ),
          )
          .orderBy(asc(users.id));
  return rows.map((r) => ({ id: r.id, nickname: r.nickname || r.username }));
}

/** 成员分配的审计快照（写前/写后共用裸查询，避免操作者被本次变更移出后快照 403、审计丢失） */
export async function getWikiSpaceMembersBeforeAudit(spaceId: number) {
  const members = await queryWikiSpaceMembers(spaceId);
  return { spaceId, members: members.map((m) => ({ userId: m.userId, nickname: m.nickname, role: m.role })) };
}

// ─── 访问控制 ─────────────────────────────────────────────────────────────────

/**
 * 当前用户在空间中的有效角色：
 * 超管 → owner；成员 → 成员角色；公开空间非成员 → viewer；私有空间非成员 → null。
 */
export async function getMySpaceRole(
  spaceId: number,
  opts: { allowDisabled?: boolean } = {},
): Promise<WikiSpaceMemberRole | null> {
  const space = await ensureWikiSpaceExists(spaceId);
  if (isSuperAdmin()) return 'owner';
  // 停用空间冻结成员阅读/写入（管理口径显式 allowDisabled 才放行，见空间管理操作）
  if (space.status !== 'enabled' && !opts.allowDisabled) return null;
  const [member] = await db
    .select({ role: wikiSpaceMembers.role })
    .from(wikiSpaceMembers)
    .where(buildWhere(eq(wikiSpaceMembers.spaceId, spaceId), eq(wikiSpaceMembers.userId, currentUser().userId)))
    .limit(1);
  if (member) return member.role;
  return space.visibility === 'public' ? 'viewer' : null;
}

/** 校验当前用户在空间内至少具备 minRole 角色，返回实际角色 */
export async function ensureSpaceRole(
  spaceId: number,
  minRole: WikiSpaceMemberRole,
  opts: { allowDisabled?: boolean } = {},
): Promise<WikiSpaceMemberRole> {
  const role = await getMySpaceRole(spaceId, opts);
  if (!role || ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new HTTPException(403, { message: '没有该知识空间的操作权限' });
  }
  return role;
}

/** 角色等级比较（供其他 wiki service 复用） */
export function spaceRoleAtLeast(role: WikiSpaceMemberRole | null, minRole: WikiSpaceMemberRole): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[minRole];
}

// ─── 文档中心：我可访问的空间 ─────────────────────────────────────────────────

export async function listMyWikiSpaces() {
  const where = buildWhere(eq(wikiSpaces.status, 'enabled'), tenantCondition(wikiSpaces, currentUser()));
  const rows = await db.select().from(wikiSpaces).where(where).orderBy(asc(wikiSpaces.sort), asc(wikiSpaces.id));
  if (rows.length === 0) return [];

  const memberships = await db
    .select({ spaceId: wikiSpaceMembers.spaceId, role: wikiSpaceMembers.role })
    .from(wikiSpaceMembers)
    .where(
      buildWhere(
        inArray(
          wikiSpaceMembers.spaceId,
          rows.map((r) => r.id),
        ),
        eq(wikiSpaceMembers.userId, currentUser().userId),
      ),
    );
  const roleMap = new Map(memberships.map((m) => [m.spaceId, m.role]));
  const superAdmin = isSuperAdmin();

  return rows
    .map((r) => {
      const myRole: WikiSpaceMemberRole | null = superAdmin
        ? 'owner'
        : (roleMap.get(r.id) ?? (r.visibility === 'public' ? 'viewer' : null));
      return { ...mapWikiSpace(r), myRole };
    })
    .filter((r) => r.myRole !== null);
}
