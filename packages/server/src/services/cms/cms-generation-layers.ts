import { eq, sql } from 'drizzle-orm';
import { cmsDeployments } from '../../db/schema';
import type { DbExecutor } from '../../db/types';

export interface CmsDeploymentLayer {
  contentOnly: boolean;
  configGenerationId: number | null;
}

export interface CmsGenerationChain extends CmsDeploymentLayer {
  schemas: string[];
  configGenerationIds: number[];
  storageAvailable: boolean;
}

export function cmsGenerationSchemaName(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid CMS generation id');
  return `cms_generation_${id}`;
}

/** Full/overlay generations own configuration tables (or a subset); content layers own content tables and fall back to config schemas. */
export async function readCmsDeploymentLayer(executor: DbExecutor, generationId: number): Promise<CmsDeploymentLayer> {
  const [deployment] = await executor
    .select({ contentOnly: cmsDeployments.contentOnly, configGenerationId: cmsDeployments.configGenerationId })
    .from(cmsDeployments)
    .where(eq(cmsDeployments.id, generationId))
    .limit(1);
  if (!deployment) return { contentOnly: false, configGenerationId: null };
  const configGenerationId =
    Number.isSafeInteger(deployment.configGenerationId) && (deployment.configGenerationId ?? 0) > 0
      ? deployment.configGenerationId!
      : null;
  return { contentOnly: deployment.contentOnly === true, configGenerationId };
}

/** Follow configuration fallback links from a generation. Content layers lead to their configuration parent. */
export async function readCmsGenerationChain(executor: DbExecutor, generationId: number): Promise<CmsGenerationChain> {
  const own = cmsGenerationSchemaName(generationId);
  const rows = await executor.execute<{
    id: number;
    contentOnly: boolean;
    configGenerationId: number | null;
    storageState: string | null;
  }>(sql`
    WITH RECURSIVE layers AS (
      SELECT id, content_only, config_generation_id, ARRAY[id] AS visited, 1 AS depth
      FROM public.cms_deployments WHERE id = ${generationId}
      UNION ALL
      SELECT parent.id, parent.content_only, parent.config_generation_id, layers.visited || parent.id, layers.depth + 1
      FROM layers JOIN public.cms_deployments parent ON parent.id = layers.config_generation_id
      WHERE layers.depth < 100 AND parent.id > 0 AND NOT (parent.id = ANY(layers.visited))
    )
    SELECT layers.id, layers.content_only AS "contentOnly", layers.config_generation_id AS "configGenerationId",
      storage.storage_state AS "storageState"
    FROM layers
    LEFT JOIN public.cms_deployment_storage storage ON storage.deployment_id = layers.id
    ORDER BY layers.depth
  `);
  const configGenerationIds = rows.slice(1).map((row) => row.id);
  const head = rows[0];
  const directConfigId = head?.configGenerationId ?? 0;
  return {
    schemas: [own, ...configGenerationIds.map(cmsGenerationSchemaName)],
    configGenerationIds,
    storageAvailable: rows.every((row) => row.storageState == null || row.storageState === 'available'),
    contentOnly: head?.contentOnly === true,
    configGenerationId: directConfigId > 0 ? directConfigId : null,
  };
}

export function cmsGenerationSearchPath(
  generationId: number,
  layer?: Pick<CmsDeploymentLayer, 'contentOnly' | 'configGenerationId'>,
): string {
  const own = cmsGenerationSchemaName(generationId);
  if (layer?.configGenerationId) return `${own},${cmsGenerationSchemaName(layer.configGenerationId)},public`;
  return `${own},public`;
}

export async function cmsGenerationReadSearchPath(executor: DbExecutor, generationId: number): Promise<string> {
  const chain = await readCmsGenerationChain(executor, generationId);
  return cmsChainSearchPath(chain);
}

export function cmsChainSearchPath(chain: CmsGenerationChain): string {
  return `${chain.schemas.join(',')},public`;
}

/** Resolve which schema in a generation's fallback chain currently owns each relation. */
export async function resolveCmsGenerationTableSchemas(
  executor: DbExecutor,
  generationId: number,
  tables: readonly string[],
  pinnedSchemas?: readonly string[],
): Promise<Map<string, string>> {
  if (!tables.length) return new Map();
  const schemas = pinnedSchemas ?? (await readCmsGenerationChain(executor, generationId)).schemas;
  const rows = await executor.execute<{ schema: string; name: string }>(sql`
    select n.nspname as schema, c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (${sql.join(
      schemas.map((name) => sql`${name}`),
      sql`, `,
    )})
      and c.relname in (${sql.join(
        [...new Set(tables)].map((name) => sql`${name}`),
        sql`, `,
      )})
  `);
  const present = new Set(rows.map((row) => `${row.schema}.${row.name}`));
  const result = new Map<string, string>();
  for (const table of tables)
    for (const schema of schemas)
      if (present.has(`${schema}.${table}`)) {
        result.set(table, schema);
        break;
      }
  return result;
}

export async function resolveCmsTableSchema(
  executor: DbExecutor,
  generationId: number,
  table: string,
): Promise<string | null> {
  return (await resolveCmsGenerationTableSchemas(executor, generationId, [table])).get(table) ?? null;
}

export async function resolveCmsConfigGenerationId(executor: DbExecutor, generationId: number): Promise<number> {
  const chain = await readCmsGenerationChain(executor, generationId);
  const configId = chain.configGenerationIds[0] ?? (chain.contentOnly ? chain.configGenerationId : generationId);
  return configId ?? generationId;
}

export function cmsGenerationSchemaNameFromChain(tableSchema: string | undefined, fallbackId: number): string {
  return tableSchema ?? cmsGenerationSchemaName(fallbackId);
}
