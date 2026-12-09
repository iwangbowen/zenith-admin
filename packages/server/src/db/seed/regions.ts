import { regions } from '../schema';
import logger from '../../lib/logger';
import type { SeedContext } from './context';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const { provinces, cities, areas } = require('china-division') as {
  provinces: Array<{ code: string; name: string }>;
  cities: Array<{ code: string; name: string; provinceCode: string }>;
  areas: Array<{ code: string; name: string; cityCode: string; provinceCode: string }>;
};

export async function seedRegions(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 11. 地区数据（来源：china-division 包）────────────────────────────────
  const regionRows = [
    ...provinces.map((p, i) => ({
      code: p.code,
      name: p.name,
      level: 'province' as const,
      parentCode: null,
      sort: i,
      status: 'enabled' as const,
    })),
    ...cities.map((c, i) => ({
      code: c.code,
      name: c.name,
      level: 'city' as const,
      parentCode: c.provinceCode,
      sort: i,
      status: 'enabled' as const,
    })),
    ...areas.map((a, i) => ({
      code: a.code,
      name: a.name,
      level: 'county' as const,
      parentCode: a.cityCode,
      sort: i,
      status: 'enabled' as const,
    })),
  ];
  // 批量插入，每批 500 条，避免单次参数过多
  const BATCH_SIZE = 500;
  let inserted = 0;
  for (let i = 0; i < regionRows.length; i += BATCH_SIZE) {
    const batch = regionRows.slice(i, i + BATCH_SIZE);
    await db.insert(regions).values(batch).onConflictDoNothing();
    inserted += batch.length;
  }
  logger.info(`  ✔ Regions seeded (onConflictDoNothing) — ${inserted} records`);
}
