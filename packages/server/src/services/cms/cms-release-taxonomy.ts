import { inArray, sql } from 'drizzle-orm';
import type { CmsReleaseRow } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { readCmsGenerationConfigurationRows } from './cms-generation-storage.service';

type TaxonomyTable = 'cms_tags' | 'cms_vocabularies';

/** Capture only taxonomy definitions missing from the selected public baseline. */
export async function withCmsRevisionTaxonomyRows(
  tx: DbTransaction,
  siteId: number,
  baseGenerationId: number | null,
  tagIds: readonly number[],
  snapshot: CmsReleaseRow['configurationSnapshot'],
): Promise<CmsReleaseRow['configurationSnapshot']> {
  const next = structuredClone(snapshot);
  const effectiveRows = async (table: TaxonomyTable, columns: string[]) => {
    const base =
      baseGenerationId && !snapshot.replaceAll.includes(table)
        ? await readCmsGenerationConfigurationRows(tx, baseGenerationId, table, columns)
        : [];
    const rows = new Map(base.map((row) => [Number(row.id), row]));
    for (const row of snapshot.tables[table] ?? []) {
      if (!snapshot.insertOnly?.includes(table) || !rows.has(Number(row.id))) rows.set(Number(row.id), row);
    }
    return rows;
  };
  const captureMissing = async (
    table: TaxonomyTable,
    ids: number[],
    effective: Map<number, Record<string, unknown>>,
  ) => {
    const missing = ids.filter((id) => !effective.has(id));
    if (!missing.length || snapshot.replaceAll.includes(table)) return;
    const rows = await tx.execute<{ row: Record<string, unknown> }>(
      sql`SELECT to_jsonb(t) AS row FROM public.${sql.identifier(table)} t WHERE t.site_id=${siteId} AND ${inArray(sql`t.id`, missing)}`,
    );
    if (!rows.length) return;
    next.tables[table] = [...(next.tables[table] ?? []), ...rows.map((entry) => entry.row)];
    next.insertOnly = [...new Set([...(next.insertOnly ?? []), table])];
    for (const { row } of rows) effective.set(Number(row.id), row);
  };
  const tags = await effectiveRows('cms_tags', ['id', 'parent_id', 'vocabulary_id']);
  const seen = new Set<number>();
  const vocabularyIds = new Set<number>();
  let pending = [...new Set(tagIds)];
  while (pending.length) {
    await captureMissing('cms_tags', pending, tags);
    const parents = new Set<number>();
    for (const id of pending) {
      seen.add(id);
      const tag = tags.get(id);
      if (tag?.vocabulary_id != null) vocabularyIds.add(Number(tag.vocabulary_id));
      if (tag?.parent_id != null) parents.add(Number(tag.parent_id));
    }
    pending = [...parents].filter((id) => !seen.has(id));
  }
  const vocabularies = await effectiveRows('cms_vocabularies', ['id']);
  await captureMissing('cms_vocabularies', [...vocabularyIds], vocabularies);
  return next;
}
