import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { eq, sql } from 'drizzle-orm';

const { values } = parseArgs({ options: { output: { type: 'string' }, revision: { type: 'string' } } });
process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
const url = new URL(process.env.DATABASE_URL!);
const database = process.env.ZENITH_PERF_DATABASE ?? 'zenith_perf_20261218';
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^zenith_perf_[a-z0-9_]+$/.test(database)) {
  throw new Error('Use a disposable local benchmark database');
}
url.pathname = `/${database}`;
process.env.DATABASE_URL = url.toString();
process.env.LOG_LEVEL = 'warn';
process.env.LOG_SQL = 'false';

const { closeDb, db } = await import('../src/db');
const { closeRedis } = await import('../src/lib/redis');
const { cmsDeployments, cmsDeploymentStorage, cmsReleases, cmsSiteGenerations, cmsSites } =
  await import('../src/db/schema');
const { withCmsPublicGeneration } = await import('../src/services/cms/cms-generation-storage.service');

async function benchmark(depth: number) {
  const [site] = await db
    .insert(cmsSites)
    .values({ name: 'Read-path benchmark', code: `perf-${randomUUID().slice(0, 8)}` })
    .returning();
  const ids: number[] = [];
  const samples: number[] = [];
  try {
    const [release] = await db.insert(cmsReleases).values({ siteId: site.id, name: 'Read-path fixture' }).returning();
    for (let level = 0; level < depth; level++) {
      const [generation] = await db
        .insert(cmsDeployments)
        .values({ siteId: site.id, releaseId: release.id, configGenerationId: ids.at(-1) ?? null, status: 'retired' })
        .returning();
      ids.push(generation.id);
      const schema = sql.identifier(`cms_generation_${generation.id}`);
      await db.insert(cmsDeploymentStorage).values({ deploymentId: generation.id });
      await db.execute(sql`create schema ${schema}`);
      await db.execute(sql`create table ${schema}.cms_site_projection (marker int)`);
      await db.execute(sql`insert into ${schema}.cms_site_projection values (${level})`);
    }
    await db.insert(cmsSiteGenerations).values({ siteId: site.id, activeGenerationId: ids.at(-1)! });
    for (let index = 0; index < 55; index++) {
      const started = performance.now();
      const marker = await withCmsPublicGeneration(site.id, async () => {
        const [row] = await db.execute<{ marker: number }>(sql`select marker from cms_site_projection`);
        return row.marker;
      });
      if (marker !== depth - 1) throw new Error(`Read from the wrong generation at depth ${depth}`);
      if (index >= 5) samples.push(Number((performance.now() - started).toFixed(3)));
    }
    const sorted = [...samples].sort((a, b) => a - b);
    return { depth, p50Ms: sorted[24], p95Ms: sorted[47], samples };
  } finally {
    await db.delete(cmsSiteGenerations).where(eq(cmsSiteGenerations.siteId, site.id));
    for (const id of ids.reverse()) {
      await db.execute(sql`drop schema if exists ${sql.identifier(`cms_generation_${id}`)} cascade`);
      await db.delete(cmsDeployments).where(eq(cmsDeployments.id, id));
    }
    await db.delete(cmsSites).where(eq(cmsSites.id, site.id));
  }
}

try {
  const results = [await benchmark(1), await benchmark(5)];
  console.table(results.map(({ samples: _, ...row }) => row));
  if (values.output)
    await writeFile(
      values.output,
      `${JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          revision: values.revision,
          node: process.version,
          warmups: 5,
          runs: 50,
          results,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
} finally {
  await Promise.all([closeDb(), closeRedis()]);
}
