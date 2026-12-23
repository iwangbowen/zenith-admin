import { HTTPException } from 'hono/http-exception';
import { asc, eq } from 'drizzle-orm';
import { WIKI_DOC_CONTENT_MAX_CHARS, wikiTemplateContract, wikiTemplateSchema } from '@zenith/shared/wiki';
import { db } from '../../db';
import { wikiTemplates } from '../../db/schema';
import { config } from '../../config';
import { currentUser, isSuperAdmin } from '../../lib/context';
import { defineCrudService } from '../../lib/crud-service';
import { entityMapper } from '../../lib/entity-map';
import { getCreateTenantId } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { wikiInheritedTenantCondition } from './access';

export const mapWikiTemplate = entityMapper(wikiTemplateSchema);

/** 平台行（tenantId 为 null）多租户开启时仅平台管理员可改删；单租户模式放行 */
function assertPlatformTemplateWritable(existing: { tenantId: number | null; createdBy: number | null }) {
  if (!config.multiTenantMode || isSuperAdmin()) return;
  if (existing.tenantId === null) {
    throw new HTTPException(403, { message: '平台模板仅平台管理员可修改' });
  }
}

export const wikiTemplateService = defineCrudService(wikiTemplateContract, {
  table: wikiTemplates,
  map: mapWikiTemplate,
  notFound: '模板不存在',
  scope: () => wikiInheritedTenantCondition(wikiTemplates.tenantId),
  defaults: () => ({ tenantId: getCreateTenantId(currentUser()) }),
  list: (q) => ({
    where: [
      keywordCondition(q.keyword, [wikiTemplates.name, wikiTemplates.description]),
      q.status ? eq(wikiTemplates.status, q.status) : undefined,
    ],
    orderBy: [asc(wikiTemplates.sort), asc(wikiTemplates.id)],
  }),
  create: {
    before: (input) => {
      if (input.content.length > WIKI_DOC_CONTENT_MAX_CHARS) {
        throw new HTTPException(400, { message: `模板内容不能超过 ${WIKI_DOC_CONTENT_MAX_CHARS} 字符` });
      }
    },
  },
  update: {
    before: (input, existing) => {
      assertPlatformTemplateWritable(existing);
      if (
        input.content !== undefined &&
        input.content.length > WIKI_DOC_CONTENT_MAX_CHARS &&
        input.content !== existing.content
      ) {
        throw new HTTPException(400, { message: `模板内容不能超过 ${WIKI_DOC_CONTENT_MAX_CHARS} 字符` });
      }
    },
  },
  remove: {
    before: (existing) => assertPlatformTemplateWritable(existing),
  },
});

export const {
  list: listWikiTemplates,
  get: getWikiTemplate,
  ensure: ensureWikiTemplateExists,
  create: createWikiTemplate,
  update: updateWikiTemplate,
  remove: deleteWikiTemplate,
} = wikiTemplateService;

/** 全部启用模板（编辑器选用下拉）：按当前租户继承可见范围 */
export async function listAllWikiTemplates() {
  const rows = await db
    .select()
    .from(wikiTemplates)
    .where(buildWhere(eq(wikiTemplates.status, 'enabled'), wikiInheritedTenantCondition(wikiTemplates.tenantId)))
    .orderBy(asc(wikiTemplates.sort), asc(wikiTemplates.id));
  return rows.map(mapWikiTemplate);
}
