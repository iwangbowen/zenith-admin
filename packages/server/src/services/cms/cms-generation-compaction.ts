import { and, eq, sql } from 'drizzle-orm';
import { cmsDeployments, cmsDeploymentStorage } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { hashCmsDeploymentManifest } from './cms-generation-storage.service';
import { cmsGenerationSchemaName } from './cms-generation-layers';

function quoteIdentifier(name: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Invalid CMS generation identifier');
  return `"${name}"`;
}

async function copyMissingTables(tx: DbTransaction, parentSchema: string, childSchema: string): Promise<void> {
  const parent = quoteIdentifier(parentSchema);
  const child = quoteIdentifier(childSchema);
  const parentRelations = await tx.execute<{ name: string; kind: string }>(sql`
    select c.relname as name, c.relkind::text as kind from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname=${parentSchema} and c.relkind in ('r','m','v') order by c.relname
  `);
  const childRelations = new Set(
    (
      await tx.execute<{ name: string }>(sql`
    select c.relname as name from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname=${childSchema}
  `)
    ).map((row) => row.name),
  );
  for (const relation of parentRelations) {
    if (relation.kind !== 'r' && relation.kind !== 'm') continue;
    if (
      ['cms_build_targets', 'cms_generation_revision_refs'].includes(relation.name) ||
      childRelations.has(relation.name)
    )
      continue;
    const columns = (
      await tx.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_schema=${parentSchema} and table_name=${relation.name} and is_generated='NEVER' order by ordinal_position
    `)
    )
      .map((row) => quoteIdentifier(row.name))
      .join(',');
    await tx.execute(
      sql.raw(
        `CREATE TABLE ${child}.${quoteIdentifier(relation.name)} (LIKE ${parent}.${quoteIdentifier(relation.name)} INCLUDING ALL)`,
      ),
    );
    if (columns)
      await tx.execute(
        sql.raw(
          `INSERT INTO ${child}.${quoteIdentifier(relation.name)} (${columns}) OVERRIDING SYSTEM VALUE SELECT ${columns} FROM ${parent}.${quoteIdentifier(relation.name)}`,
        ),
      );
    childRelations.add(relation.name);
  }
  if (childRelations.has('cms_site_projection') && !childRelations.has('cms_sites')) {
    const siteColumns = await tx.execute<{ name: string }>(
      sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema='public' AND table_name='cms_sites' ORDER BY ordinal_position`,
    );
    const projection = siteColumns
      .map(({ name }) =>
        name === 'settings'
          ? `p.settings || coalesce((SELECT jsonb_build_object('captchaEnabled',live.settings->'captchaEnabled','indexNowKey',live.settings->'indexNowKey') FROM public.cms_sites live WHERE live.id=p.id),'{}'::jsonb) AS settings`
          : `p.${quoteIdentifier(name)}`,
      )
      .join(',');
    await tx.execute(
      sql.raw(`CREATE VIEW ${child}.cms_sites AS SELECT ${projection} FROM ${child}.cms_site_projection p`),
    );
  }
  if (childRelations.has('cms_resource_projection') && !childRelations.has('cms_resources')) {
    await tx.execute(
      sql.raw(
        `CREATE VIEW ${child}.cms_resources AS SELECT resource.* FROM ${child}.cms_resource_projection resource WHERE NOT EXISTS (SELECT 1 FROM public.cms_asset_rights rights WHERE rights.resource_id=resource.id AND (rights.revoked OR rights.expires_at<=now()))`,
      ),
    );
  }
}

/**
 * Before a configuration generation schema is purged, materialize the tables it still supplies into direct
 * retained children and reparent them to the next ancestor. Public visibility and effective rows stay identical.
 */
export async function flattenCmsGenerationChildren(tx: DbTransaction, parentId: number): Promise<number> {
  const [parent] = await tx
    .select({ configGenerationId: cmsDeployments.configGenerationId })
    .from(cmsDeployments)
    .where(eq(cmsDeployments.id, parentId))
    .limit(1);
  if (!parent) return 0;
  const children = await tx
    .select({ id: cmsDeployments.id, snapshot: cmsDeployments.snapshot, status: cmsDeployments.status })
    .from(cmsDeployments)
    .leftJoin(cmsDeploymentStorage, eq(cmsDeploymentStorage.deploymentId, cmsDeployments.id))
    .where(
      and(
        eq(cmsDeployments.configGenerationId, parentId),
        sql`coalesce(${cmsDeploymentStorage.storageState}, 'available') <> 'purged'`,
      ),
    );
  if (!children.length) return 0;
  const parentSchema = cmsGenerationSchemaName(parentId);
  const nextParent = parent.configGenerationId ?? null;
  const [nextParentDeployment] = nextParent
    ? await tx
        .select({ manifestHash: cmsDeployments.manifestHash })
        .from(cmsDeployments)
        .where(eq(cmsDeployments.id, nextParent))
        .limit(1)
    : [];
  for (const child of children) {
    await copyMissingTables(tx, parentSchema, cmsGenerationSchemaName(child.id));
    if (child.snapshot) {
      const snapshot = {
        ...child.snapshot,
        configGenerationId: nextParent,
        configManifestHash: nextParentDeployment?.manifestHash ?? null,
      };
      await tx
        .update(cmsDeployments)
        .set({ configGenerationId: nextParent, snapshot, manifestHash: hashCmsDeploymentManifest(snapshot) })
        .where(eq(cmsDeployments.id, child.id));
    } else {
      await tx.update(cmsDeployments).set({ configGenerationId: nextParent }).where(eq(cmsDeployments.id, child.id));
    }
  }
  return children.length;
}
