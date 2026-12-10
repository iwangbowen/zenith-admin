import { createHash } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { db, withDbExecutor } from '../../db';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { cmsDeploymentStorage, type CmsDeploymentSnapshot } from '../../db/schema';
import { cmsDeployments } from '../../db/schema/cms-releases';
import { cmsDeliverySnapshot, cmsGenerationContext, withCmsDeliverySnapshot, withCmsGenerationContext } from './cms-generation-context';
import { readCmsGenerationDelivery } from './cms-generation-delivery';
import { readCmsVisibilityEpoch } from './cms-delivery-state';
import { cmsDeliveryEpochRequiresDynamic } from './cms-delivery-markers';
import { CMS_STATIC_ROOT, isStrictlyWithin } from './cms-static-path';
import { canonicalCmsJson } from './cms-content-revisions.service';
import type { CmsConfigurationSnapshot } from '@zenith/shared/cms';
import { CMS_PUBLIC_SITE_SETTINGS, CMS_CONFIGURATION_TABLES } from './cms-public-settings';
import { cmsBuildArtifactFile } from './cms-release-build-artifacts';
import { assertCmsDeploymentStorageAvailable } from './cms-deployment-storage-state';
import { pinCmsGenerationRead, readCmsGenerationSnapshot } from './cms-generation-read';

/** Only publication definitions are copied. Sessions, permissions, submissions and telemetry remain live.
 * 定义类（站点栏目内容/模型/页面部件/互动/表单/广告）进代次快照、经发布单激活生效；评论/答卷/提交/广告事件等运行时记录保持 live。 */
const SITE_TABLES = [
  'cms_channels', 'cms_contents', 'cms_tags', 'cms_vocabularies', 'cms_content_collections', 'cms_resources', 'cms_resource_folders',
  'cms_pages', 'cms_widgets', 'cms_widget_refs', 'cms_widget_source_refs',
  'cms_friend_link_groups', 'cms_friend_links', 'cms_link_words', 'cms_redirects', 'cms_search_words',
  'cms_asset_versions',
  'cms_interactions', 'cms_interaction_questions', 'cms_forms', 'cms_ad_slots', 'cms_ads',
] as const;
const GLOBAL_DEFINITION_TABLES = ['cms_sites', 'cms_site_inheritances', 'cms_models', 'cms_model_fields', 'cms_model_versions'] as const;
const CONTENT_RELATION_TABLES = ['cms_content_tags', 'cms_content_channels', 'cms_content_relations'] as const;
export const CMS_GENERATION_TABLES = [...GLOBAL_DEFINITION_TABLES, ...SITE_TABLES, ...CONTENT_RELATION_TABLES] as const;

export function cmsGenerationSchemaName(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid CMS generation id');
  return `cms_generation_${id}`;
}
function identifier(value: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error('Invalid CMS projection identifier');
  return `"${value}"`;
}

/** Old sealed generations remain immutable; an absent new definition is an empty published set. */
export async function hasCmsGenerationTable(executor: DbExecutor, generationId: number, table: typeof CMS_GENERATION_TABLES[number]): Promise<boolean> {
  const [row] = await executor.execute<{ present: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=${cmsGenerationSchemaName(generationId)} AND table_name=${table}) AS present`);
  return row?.present === true;
}

/** Read only columns actually frozen in the base; never fall back to working public configuration. */
export async function readCmsGenerationConfigurationRows(executor: DbExecutor, generationId: number, table: typeof CMS_CONFIGURATION_TABLES[number], selectedColumns?: readonly string[]): Promise<Record<string, unknown>[]> {
  const namespace = cmsGenerationSchemaName(generationId);
  const sourceTable = table === 'cms_sites' ? 'cms_site_projection' : table === 'cms_resources' ? 'cms_resource_projection' : table;
  const columns = await executor.execute<{ name: string }>(sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema=${namespace} AND table_name=${sourceTable} ORDER BY ordinal_position`);
  if (!columns.length) return [];
  const selected = columns.filter(column => !selectedColumns || selectedColumns.includes(column.name)).map(column => identifier(column.name));
  if (!selected.length) return [];
  const rows = await executor.execute<{ row: Record<string, unknown> }>(sql.raw(`SELECT to_jsonb(candidate) AS row FROM (SELECT ${selected.join(',')} FROM ${identifier(namespace)}.${identifier(sourceTable)}) candidate`));
  return rows.map(row => row.row);
}

/** All identifiers come from a closed list or a server-generated positive database id. */
export async function createCmsGenerationStorage(tx: DbTransaction, siteId: number, generationId: number, baseGenerationId?: number | null, configuration: CmsConfigurationSnapshot = { tables: {}, replaceAll: [] }): Promise<void> {
  await assertCmsDeploymentStorageAvailable(tx, generationId);
  if (baseGenerationId) await assertCmsDeploymentStorageAvailable(tx, baseGenerationId);
  const schema = identifier(cmsGenerationSchemaName(generationId));
  await tx.execute(sql.raw(`CREATE SCHEMA ${schema}`));
  for (const table of CMS_GENERATION_TABLES) {
    const name = identifier(table);
    await tx.execute(sql.raw(`CREATE TABLE ${schema}.${name} (LIKE public.${name} INCLUDING ALL)`));
    const columns = await tx.execute<{ name: string }>(sql`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER'
      ORDER BY ordinal_position
    `);
    const configTable = (CMS_CONFIGURATION_TABLES as readonly string[]).includes(table);
    const useBase = baseGenerationId && (configTable || table === 'cms_contents' || (CONTENT_RELATION_TABLES as readonly string[]).includes(table));
    const sourceNamespace = useBase ? cmsGenerationSchemaName(baseGenerationId!) : 'public';
    const scope = (GLOBAL_DEFINITION_TABLES as readonly string[]).includes(table)
      ? sql``
      : (CONTENT_RELATION_TABLES as readonly string[]).includes(table)
        ? sql` WHERE content_id IN (SELECT id FROM ${sql.raw(baseGenerationId ? `${identifier(cmsGenerationSchemaName(baseGenerationId))}.cms_content_projection` : 'public.cms_contents')} WHERE site_id = ${siteId})`
        : table === 'cms_interaction_questions'
          ? sql` WHERE interaction_id IN (SELECT id FROM ${sql.identifier(sourceNamespace)}.cms_interactions WHERE site_id = ${siteId})`
          : table === 'cms_ads'
            ? sql` WHERE slot_id IN (SELECT id FROM ${sql.identifier(sourceNamespace)}.cms_ad_slots WHERE site_id = ${siteId})`
            : sql` WHERE site_id = ${siteId}`;
    const sourceTable = useBase && table === 'cms_sites' ? 'cms_site_projection' : useBase && table === 'cms_resources' ? 'cms_resource_projection' : useBase && table === 'cms_contents' ? 'cms_content_projection' : table;
    const sourceColumns = useBase ? await tx.execute<{ name: string }>(sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema=${sourceNamespace} AND table_name=${sourceTable}`) : columns;
    const available = new Set(sourceColumns.map(column => column.name));
    // Omitted target columns receive their declared defaults; missing new tables receive no working rows.
    const copied = columns.filter(column => available.has(column.name));
    if (copied.length && (baseGenerationId || !['cms_content_collections', 'cms_pages', 'cms_widgets', 'cms_widget_refs', 'cms_widget_source_refs'].includes(table))) {
      const names = copied.map(column => identifier(column.name)).join(',');
      const selected = copied.map(column => table === 'cms_sites' && column.name === 'settings'
        ? `jsonb_strip_nulls(jsonb_build_object(${CMS_PUBLIC_SITE_SETTINGS.map(key => `'${key}', settings->'${key}'`).join(',')}))`
        : (table === 'cms_interactions' || table === 'cms_forms') && column.name === 'turnstile_secret'
          ? `NULL::varchar AS ${identifier(column.name)}`
          : identifier(column.name)).join(',');
      await tx.execute(sql`${sql.raw(`INSERT INTO ${schema}.${name} (${names}) OVERRIDING SYSTEM VALUE SELECT ${selected} FROM ${identifier(sourceNamespace)}.${identifier(sourceTable)}`)}${scope}`);
    }
    const frozen = configuration.tables[table];
    if (configTable && frozen) {
      const insertOnly = Boolean(baseGenerationId && configuration.insertOnly?.includes(table) && !configuration.replaceAll.includes(table));
      if (configuration.replaceAll.includes(table)) await tx.execute(sql.raw(`DELETE FROM ${schema}.${name}`));
      else if (table === 'cms_widget_refs' && configuration.pageIds?.length) await tx.execute(sql`DELETE FROM ${sql.raw(`${schema}.${name}`)} WHERE owner_type='page' AND owner_id IN (${sql.join(configuration.pageIds.map((id) => sql`${id}`), sql`,`)})`);
      else if (table === 'cms_widget_source_refs' && configuration.widgetIds?.length) await tx.execute(sql`DELETE FROM ${sql.raw(`${schema}.${name}`)} WHERE widget_id IN (${sql.join(configuration.widgetIds.map((id) => sql`${id}`), sql`,`)})`);
      else if (frozen.length && !insertOnly) await tx.execute(sql`DELETE FROM ${sql.raw(`${schema}.${name}`)} WHERE id IN (${sql.join(frozen.map((row) => sql`${Number(row.id)}`), sql`,`)})`);
      const removedIds = configuration.deleteIds?.[table] ?? [];
      if (removedIds.length) await tx.execute(sql`DELETE FROM ${sql.raw(`${schema}.${name}`)} WHERE id IN (${sql.join(removedIds.map((id) => sql`${id}`), sql`,`)})`);
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const row of frozen) {
        const names = columns.filter(column => Object.hasOwn(row, column.name)).map(column => identifier(column.name)).join(',');
        if (!names) throw new HTTPException(409, { message: '固定配置缺少可用字段，请重新准备发布单' });
        const batch = groups.get(names) ?? []; batch.push(row); groups.set(names, batch);
      }
      for (const [names, rows] of groups) await tx.execute(sql`INSERT INTO ${sql.raw(`${schema}.${name} (${names})`)} OVERRIDING SYSTEM VALUE SELECT ${sql.raw(names)} FROM jsonb_populate_recordset(NULL::${sql.raw(`public.${name}`)}, ${JSON.stringify(rows)}::jsonb)${insertOnly ? sql` ON CONFLICT (id) DO NOTHING` : sql``}`);
    }
    if (table === 'cms_sites') {
      await tx.execute(sql.raw(`ALTER TABLE ${schema}.cms_sites RENAME TO cms_site_projection`));
      const projection = columns.map((column) => column.name === 'settings'
        ? `p.settings || coalesce((SELECT jsonb_build_object('captchaEnabled',live.settings->'captchaEnabled','indexNowKey',live.settings->'indexNowKey') FROM public.cms_sites live WHERE live.id=p.id),'{}'::jsonb) AS settings`
        : `p.${identifier(column.name)}`).join(',');
      await tx.execute(sql.raw(`CREATE VIEW ${schema}.cms_sites AS SELECT ${projection} FROM ${schema}.cms_site_projection p`));
    }
  }
  const [directoryOwner] = await tx.execute<{ code: string }>(sql`select code from ${sql.raw(schema)}.cms_site_projection where id=${siteId}`);
  if (!directoryOwner?.code) throw new Error('公开站点快照缺少静态目录标识');
  // 工作区预览用 nextval 预占命名空间 id 且不建 deployment 行（事务回滚后无残留）：
  // storage 行以外键挂载 deployment，无行可挂时跳过，避免 FK 500
  const [deployment] = await tx.select({ id: cmsDeployments.id }).from(cmsDeployments).where(eq(cmsDeployments.id, generationId)).limit(1);
  if (deployment) {
    await tx.insert(cmsDeploymentStorage).values({ deploymentId: generationId, siteCode: directoryOwner.code }).onConflictDoUpdate({ target: cmsDeploymentStorage.deploymentId, set: { siteCode: sql`coalesce(${cmsDeploymentStorage.siteCode},excluded.site_code)`, updatedAt: new Date() } });
  }
}

export async function withCmsGenerationTransaction<T>(
  siteId: number, generationId: number, candidate: boolean, fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await pinCmsGenerationRead(tx, generationId);
    await assertCmsDeploymentStorageAvailable(tx, generationId);
    await tx.execute(sql`select set_config('search_path', ${`${cmsGenerationSchemaName(generationId)},public`}, true)`);
    await tx.execute(sql`select set_config('cms.preview', ${candidate ? 'true' : 'false'}, true)`);
    await tx.execute(sql`select set_config('statement_timeout', '60000', true)`);
    const delivery = await readCmsGenerationDelivery(tx, siteId, generationId, candidate);
    return withDbExecutor(tx, () => withCmsGenerationContext({ siteId, generationId, candidate, ...delivery }, () => fn(tx)));
  }, { isolationLevel: 'repeatable read', ...(candidate ? {} : { accessMode: 'read only' as const }) });
}

/** Capture the pointer and all public reads in one MVCC snapshot. No streaming response is held here. */
export async function withCmsPublicGeneration<T>(siteId: number, fn: () => Promise<T>): Promise<T> {
  if (cmsGenerationContext()) return fn();
  return readCmsGenerationSnapshot(siteId, async (tx, generationId) => {
    if (!generationId) return withDbExecutor(tx, async () => withCmsDeliverySnapshot({
      generationId: null, releaseId: null, visibilityEpoch: await readCmsVisibilityEpoch(tx, siteId), capturedVisibilityEpoch: null,
    }, fn));
    await tx.execute(sql`select set_config('search_path', ${`${cmsGenerationSchemaName(generationId)},public`}, true)`);
    await tx.execute(sql`select set_config('statement_timeout', '15000', true)`);
    const delivery = await readCmsGenerationDelivery(tx, siteId, generationId, false);
    return withDbExecutor(tx, () => withCmsGenerationContext({ siteId, generationId, candidate: false, ...delivery }, fn));
  });
}

/** Seal projections: content queries apply the live, fail-closed emergency withdrawal overlay. */
export async function sealCmsGenerationStorage(tx: DbTransaction, generationId: number, revisions: CmsDeploymentSnapshot['revisions']): Promise<void> {
  const schema = identifier(cmsGenerationSchemaName(generationId));
  await tx.execute(sql.raw(`CREATE TABLE ${schema}.cms_generation_revision_refs (content_id integer PRIMARY KEY, revision_id integer NOT NULL, hash varchar(64) NOT NULL)`));
  for (let start = 0; start < revisions.length; start += 500) {
    const batch = revisions.slice(start, start + 500);
    await tx.execute(sql`INSERT INTO ${sql.raw(schema)}.cms_generation_revision_refs (content_id,revision_id,hash) VALUES ${sql.join(batch.map((revision) => sql`(${revision.contentId},${revision.revisionId},${revision.hash})`), sql`,`)}`);
  }
  await tx.execute(sql.raw(`ALTER TABLE ${schema}.cms_contents RENAME TO cms_content_projection`));
  await tx.execute(sql.raw(`ALTER TABLE ${schema}.cms_resources RENAME TO cms_resource_projection`));
  await tx.execute(sql.raw(`CREATE VIEW ${schema}.cms_resources AS SELECT resource.* FROM ${schema}.cms_resource_projection resource WHERE NOT EXISTS (SELECT 1 FROM public.cms_asset_rights rights WHERE rights.resource_id=resource.id AND (rights.revoked OR rights.expires_at<=now()))`));
  const columns = await tx.execute<{ name: string }>(sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema='public' AND table_name='cms_contents' ORDER BY ordinal_position`);
  const projection = columns.map(({ name }) => {
    if (name === 'status') return `CASE WHEN identity.id IS NULL OR identity.deleted_at IS NOT NULL OR (identity.status <> 'published' AND coalesce(current_setting('cms.preview',true),'false')<>'true') OR suppression.content_id IS NOT NULL OR asset_guard.blocked THEN 'offline'::public.cms_content_status ELSE content.status END AS status`;
    if (['archived_at', 'deleted_at', 'locked_at', 'locked_by', 'lock_reason', 'version'].includes(name)) return `identity.${identifier(name)} AS ${identifier(name)}`;
    if (name === 'updated_at') return `greatest(content.updated_at,identity.updated_at,suppression.updated_at,asset_guard.changed_at,(SELECT activated_at FROM public.cms_deployments WHERE id=${generationId}),CASE WHEN content.expire_at<=now() THEN content.expire_at END) AS updated_at`;
    if (['view_count', 'like_count', 'favorite_count'].includes(name)) return `coalesce(identity.${identifier(name)},content.${identifier(name)}) AS ${identifier(name)}`;
    return `content.${identifier(name)}`;
  }).join(',');
  await tx.execute(sql.raw(`CREATE VIEW ${schema}.cms_contents AS
    SELECT ${projection} FROM ${schema}.cms_content_projection content
    LEFT JOIN public.cms_contents identity ON identity.id=content.id
    LEFT JOIN public.cms_content_suppressions suppression ON suppression.content_id=content.id
    LEFT JOIN LATERAL (
      SELECT coalesce(bool_or(rights.revoked=true OR rights.expires_at<=now()),false) AS blocked,
        greatest(max(rights.updated_at),max(CASE WHEN rights.expires_at<=now() THEN rights.expires_at END)) AS changed_at
      FROM ${schema}.cms_generation_revision_refs revision_ref
      INNER JOIN public.cms_content_revisions revision ON revision.id=revision_ref.revision_id
      CROSS JOIN LATERAL jsonb_object_keys(coalesce(revision.snapshot->'assetVersions','{}'::jsonb)) asset(resource_id)
      INNER JOIN public.cms_asset_rights rights ON rights.resource_id=asset.resource_id::integer
      WHERE revision_ref.content_id=content.id
    ) asset_guard ON true`));
}

/** A runtime withdrawal/expiry invalidates aggregate static HTML as well as the detail route. */
export async function cmsGenerationNeedsDynamicDelivery(siteId: number): Promise<boolean> {
  const context = cmsGenerationContext();
  if (!context) return false;
  if (cmsDeliveryEpochRequiresDynamic(cmsDeliverySnapshot())) return true;
  const schema = identifier(cmsGenerationSchemaName(context.generationId));
  const rows = await db.execute<{ blocked: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM ${sql.raw(schema)}.cms_content_projection p
      WHERE p.status='published' AND (
        p.expire_at<=now() OR p.top_expire_at<=now()
        OR EXISTS (SELECT 1 FROM public.cms_contents current_content WHERE current_content.id=p.id AND current_content.archived_at IS DISTINCT FROM p.archived_at)
        OR NOT EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_contents visible WHERE visible.id=p.id AND visible.status='published')
      )
    ) OR EXISTS (SELECT 1 FROM public.cms_content_suppressions WHERE site_id=${siteId})
    OR EXISTS (SELECT 1 FROM public.cms_asset_rights rights JOIN ${sql.raw(schema)}.cms_resource_projection resource ON resource.id=rights.resource_id WHERE rights.revoked OR rights.expires_at<=now())
    OR EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_forms f WHERE f.status='enabled' AND NOT EXISTS (SELECT 1 FROM public.cms_forms live WHERE live.id=f.id AND live.status='enabled'))
    OR EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_interactions i WHERE i.status='published' AND NOT EXISTS (SELECT 1 FROM public.cms_interactions live WHERE live.id=i.id AND live.status='published'))
    OR EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_ads a WHERE a.status='enabled' AND NOT EXISTS (SELECT 1 FROM public.cms_ads live WHERE live.id=a.id AND live.status='enabled'))
    OR EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_ads a JOIN public.cms_deployments d ON d.id=${context.generationId}
      WHERE a.status='enabled' AND ((a.start_at>(d.snapshot->>'createdAt')::timestamptz AND a.start_at<=now()) OR (a.end_at>(d.snapshot->>'createdAt')::timestamptz AND a.end_at<=now())))
    OR EXISTS (SELECT 1 FROM ${sql.raw(schema)}.cms_interactions i JOIN public.cms_deployments d ON d.id=${context.generationId}
      WHERE i.status='published' AND ((i.start_at>(d.snapshot->>'createdAt')::timestamptz AND i.start_at<=now()) OR (i.end_at>(d.snapshot->>'createdAt')::timestamptz AND i.end_at<=now()))) AS blocked
  `);
  return rows[0]?.blocked === true;
}

export async function cmsGenerationManifest(tx: DbTransaction, generationId: number, revisions: CmsDeploymentSnapshot['revisions'], sealed = false): Promise<{ snapshot: CmsDeploymentSnapshot; hash: string }> {
  const schema = identifier(cmsGenerationSchemaName(generationId));
  const tables: CmsDeploymentSnapshot['tables'] = {};
  for (const table of CMS_GENERATION_TABLES) {
    const rows = await tx.execute<{ count: string; hash: string }>(sql.raw(
      `SELECT count(*)::text AS count, md5(coalesce(string_agg(md5(row_to_json(t)::text), '' ORDER BY md5(row_to_json(t)::text)), '')) AS hash FROM ${schema}.${identifier(table === 'cms_sites' ? 'cms_site_projection' : sealed && table === 'cms_contents' ? 'cms_content_projection' : sealed && table === 'cms_resources' ? 'cms_resource_projection' : table)} t`,
    ));
    tables[table] = [{ count: Number(rows[0]?.count ?? 0), hash: rows[0]?.hash ?? '' }];
  }
  const snapshot: CmsDeploymentSnapshot = { tables, revisions, sitePublicRevision: 0, createdAt: new Date().toISOString() };
  return { snapshot, hash: createHash('sha256').update(JSON.stringify({ tables, revisions })).digest('hex') };
}
export function hashCmsDeploymentManifest(snapshot: CmsDeploymentSnapshot): string {
  return createHash('sha256').update(canonicalCmsJson(snapshot)).digest('hex');
}

export async function collectCmsGenerationArtifacts(siteCode: string, generationId: number, onProgress?: (count: number) => Promise<void>): Promise<NonNullable<CmsDeploymentSnapshot['artifacts']>> {
  await cmsBuildArtifactFile(siteCode, generationId, 'index.html');
  cmsGenerationSchemaName(generationId);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(siteCode)) throw new Error('Invalid CMS site code');
  const root = path.resolve(CMS_STATIC_ROOT, siteCode, `generation-${generationId}`);
  if (!isStrictlyWithin(CMS_STATIC_ROOT, root)) throw new Error('Invalid generation artifact path');
  const artifacts: NonNullable<CmsDeploymentSnapshot['artifacts']> = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Publication artifacts cannot contain symbolic links');
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) {
        const bytes = await fs.readFile(file);
        artifacts.push({ path: path.relative(root, file).replaceAll('\\', '/'), checksum: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
        if (artifacts.length % 100 === 0) await onProgress?.(artifacts.length);
      }
    }
  };
  await walk(root);
  return artifacts.sort((left, right) => left.path.localeCompare(right.path));
}
export async function verifyCmsGenerationArtifacts(generationId: number, snapshot: CmsDeploymentSnapshot): Promise<void> {
  if (!snapshot.siteCode || !snapshot.artifacts?.length) throw new HTTPException(409, { message: '部署缺少完整产物清单，请重新构建后再激活或回滚' });
  let actual: NonNullable<CmsDeploymentSnapshot['artifacts']>;
  try { actual = await collectCmsGenerationArtifacts(snapshot.siteCode, generationId); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HTTPException(409, { message: '部署产物目录或文件缺失，请重新构建后再激活或回滚' });
    throw error;
  }
  if (canonicalCmsJson(actual) !== canonicalCmsJson(snapshot.artifacts)) throw new HTTPException(409, { message: '部署产物缺失、存在额外文件或校验和变化，请重新构建后再激活或回滚' });
}
