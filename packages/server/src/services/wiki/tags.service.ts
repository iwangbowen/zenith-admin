import { HTTPException } from 'hono/http-exception';
import { asc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import { wikiTagContract, wikiTagSchema } from '@zenith/shared/wiki';
import { db } from '../../db';
import { wikiDocTags, wikiTags, type WikiTagRow } from '../../db/schema';
import { defineCrudService } from '../../lib/crud-service';
import { entityMapper } from '../../lib/entity-map';
import { config } from '../../config';
import { currentUser, isSuperAdmin } from '../../lib/context';
import { buildListResult } from '../../lib/list-query';
import { getCreateTenantId } from '../../lib/tenant';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { wikiInheritedTenantCondition } from './access';

export const mapWikiTag = entityMapper(wikiTagSchema, (_row: WikiTagRow) => ({ docCount: undefined }));

type WikiTagListFilter = Omit<QueryOutputOf<typeof wikiTagContract.list>, 'page' | 'pageSize'>;

interface WikiTagWhereInput extends WikiTagListFilter {
  id?: number;
}

function buildWikiTagWhere(q: WikiTagWhereInput) {
  return buildWhere(
    q.id !== undefined ? eq(wikiTags.id, q.id) : undefined,
    keywordCondition(q.keyword, [wikiTags.name]),
    wikiInheritedTenantCondition(wikiTags.tenantId),
  );
}

/** 平台行多租户开启时仅平台管理员可改删；单租户模式放行 */
function assertPlatformTagWritable(existing: { tenantId: number | null; createdBy: number | null }) {
  if (!config.multiTenantMode || isSuperAdmin()) return;
  if (existing.tenantId === null) {
    throw new HTTPException(403, { message: '平台标签仅平台管理员可修改' });
  }
}

/** 同租户作用域内标签名预检（平台行 DB 唯一约束允许多个 null 并存，靠此兜底） */
async function assertTagNameAvailable(name: string, tenantId: number | null, excludeId?: number) {
  const [duplicated] = await db
    .select({ id: wikiTags.id })
    .from(wikiTags)
    .where(
      buildWhere(
        eq(wikiTags.name, name),
        tenantId === null ? isNull(wikiTags.tenantId) : eq(wikiTags.tenantId, tenantId),
        excludeId !== undefined ? ne(wikiTags.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (duplicated) throw new HTTPException(400, { message: '标签名称已存在' });
}

export const wikiTagService = defineCrudService(wikiTagContract, {
  table: wikiTags,
  map: mapWikiTag,
  notFound: '标签不存在',
  unique: '标签名称已存在',
  scope: () => wikiInheritedTenantCondition(wikiTags.tenantId),
  defaults: () => ({ tenantId: getCreateTenantId(currentUser()) }),
  list: (q) => ({
    where: [keywordCondition(q.keyword, [wikiTags.name])],
    orderBy: [asc(wikiTags.id)],
  }),
  create: {
    before: async (input) => {
      await assertTagNameAvailable(input.name, getCreateTenantId(currentUser()));
    },
  },
  update: {
    before: async (input, existing) => {
      assertPlatformTagWritable(existing);
      if (input.name !== undefined && input.name !== existing.name) {
        await assertTagNameAvailable(input.name, existing.tenantId, existing.id);
      }
    },
  },
  remove: {
    before: (existing) => assertPlatformTagWritable(existing),
  },
});

export async function listWikiTags(q: QueryOutputOf<typeof wikiTagContract.list>) {
  const { page, pageSize } = q;
  const where = buildWikiTagWhere(q);

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiTags, where),
    rows: () =>
      withPagination(
        db
          .select({
            tag: wikiTags,
            docCount: sql<number>`count(${wikiDocTags.docId})::int`,
          })
          .from(wikiTags)
          .leftJoin(wikiDocTags, eq(wikiTags.id, wikiDocTags.tagId))
          .where(where)
          .groupBy(wikiTags.id)
          .orderBy(asc(wikiTags.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => ({ ...mapWikiTag(r.tag), docCount: r.docCount }),
  });
}

/** 全部标签（编辑器打标下拉）：按当前租户继承可见范围 */
export async function listAllWikiTags() {
  const rows = await db
    .select()
    .from(wikiTags)
    .where(wikiInheritedTenantCondition(wikiTags.tenantId))
    .orderBy(asc(wikiTags.id));
  return rows.map(mapWikiTag);
}

export const {
  get: getWikiTag,
  ensure: ensureWikiTagExists,
  create: createWikiTag,
  update: updateWikiTag,
  remove: deleteWikiTag,
} = wikiTagService;
