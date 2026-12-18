import { eq, sql } from 'drizzle-orm';
import { cmsDeployments } from '../../db/schema';
import type { DbExecutor } from '../../db/types';

export interface CmsDeploymentLayer {
  contentOnly: boolean;
  configGenerationId: number | null;
}

export function cmsGenerationSchemaName(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid CMS generation id');
  return `cms_generation_${id}`;
}

/** Full/overlay generations own configuration tables (or a subset); content layers own content tables and fall back to config schemas. */
export async function readCmsDeploymentLayer(executor: DbExecutor, generationId: number): Promise<CmsDeploymentLayer> {
  const [deployment] = await executor.select({ contentOnly: cmsDeployments.contentOnly, configGenerationId: cmsDeployments.configGenerationId })
    .from(cmsDeployments).where(eq(cmsDeployments.id, generationId)).limit(1);
  if (!deployment) return { contentOnly: false, configGenerationId: null };
  const configGenerationId = Number.isSafeInteger(deployment.configGenerationId) && (deployment.configGenerationId ?? 0) > 0 ? deployment.configGenerationId! : null;
  return { contentOnly: deployment.contentOnly === true, configGenerationId };
}

/** Follow configuration fallback links from a generation. Content layers lead to their configuration parent. */
export async function readCmsGenerationChain(executor: DbExecutor, generationId: number): Promise<{ schemas: string[]; configGenerationIds: number[]; contentOnly: boolean; configGenerationId: number | null }> {
  const schemas: string[] = []; const configGenerationIds: number[] = []; const visited = new Set<number>();
  let current: number | null = generationId; let first = true; let contentOnly = false; let directConfig: number | null = null;
  while (current && current > 0 && !visited.has(current) && visited.size < 100) {
    visited.add(current);
    const [deployment]: Array<{ contentOnly: boolean; configGenerationId: number | null }> = await executor.select({ contentOnly: cmsDeployments.contentOnly, configGenerationId: cmsDeployments.configGenerationId })
      .from(cmsDeployments).where(eq(cmsDeployments.id, current)).limit(1);
    if (!deployment && !first) break;
    schemas.push(cmsGenerationSchemaName(current));
    if (first) { contentOnly = deployment?.contentOnly === true; directConfig = deployment?.configGenerationId && deployment.configGenerationId > 0 ? deployment.configGenerationId : null; }
    else configGenerationIds.push(current);
    const next: number | null | undefined = deployment?.configGenerationId;
    current = typeof next === 'number' && Number.isSafeInteger(next) && next > 0 ? next : null;
    first = false;
  }
  return { schemas, configGenerationIds, contentOnly, configGenerationId: directConfig };
}

export function cmsGenerationSearchPath(generationId: number, layer?: Pick<CmsDeploymentLayer, 'contentOnly' | 'configGenerationId'>): string {
  const own = cmsGenerationSchemaName(generationId);
  if (layer?.configGenerationId) return `${own},${cmsGenerationSchemaName(layer.configGenerationId)},public`;
  return `${own},public`;
}

export async function cmsGenerationReadSearchPath(executor: DbExecutor, generationId: number): Promise<string> {
  const chain = await readCmsGenerationChain(executor, generationId);
  return `${chain.schemas.join(',')},public`;
}

/** Resolve which schema in a generation's fallback chain currently owns each relation. */
export async function resolveCmsGenerationTableSchemas(executor: DbExecutor, generationId: number, tables: readonly string[]): Promise<Map<string, string>> {
  const chain = await readCmsGenerationChain(executor, generationId);
  if (!tables.length || !chain.schemas.length) return new Map();
  const rows = await executor.execute<{ schema: string; name: string }>(sql`
    select n.nspname as schema, c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (${sql.join(chain.schemas.map(name => sql`${name}`), sql`, `)})
      and c.relname in (${sql.join([...new Set(tables)].map(name => sql`${name}`), sql`, `)})
  `);
  const present = new Set(rows.map(row => `${row.schema}.${row.name}`));
  const result = new Map<string, string>();
  for (const table of tables) for (const schema of chain.schemas) if (present.has(`${schema}.${table}`)) { result.set(table, schema); break; }
  return result;
}

export async function resolveCmsTableSchema(executor: DbExecutor, generationId: number, table: string): Promise<string | null> {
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
