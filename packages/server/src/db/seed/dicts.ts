import { dicts, dictItems, fileStorageConfigs } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_DICTS, SEED_DICT_ITEMS } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedDicts(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 6. 字典数据（数据来源：@zenith/shared SEED_DICTS）────────────────────
  const dictRows = SEED_DICTS.map(({ id, name, code, description, status }) => ({
    id,
    name,
    code,
    description,
    status,
  }));
  await db.insert(dicts).overridingSystemValue().values(dictRows).onConflictDoNothing();
  await db.execute(sql`SELECT setval('dicts_id_seq', GREATEST((SELECT MAX(id) FROM dicts), 1))`);
  logger.info('  ✔ Dicts seeded (onConflictDoNothing)');

  // ─── 6. 文件服务配置 ──────────────────────────────────────────────────────
  await db
    .insert(fileStorageConfigs)
    .overridingSystemValue()
    .values({
      id: 1,
      name: '本地磁盘',
      provider: 'local',
      status: 'enabled',
      isDefault: true,
      localRootPath: 'storage/local',
      basePath: 'uploads',
      remark: '系统默认本地文件服务',
    })
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('file_storage_configs_id_seq', GREATEST((SELECT MAX(id) FROM file_storage_configs), 1))`,
  );
  logger.info('  ✔ File storage configs seeded (onConflictDoNothing)');

  // ─── 7. 字典项数据（数据来源：@zenith/shared SEED_DICT_ITEMS）─────────────
  // 只插入不存在的字典项，不覆盖用户修改的数据
  const existingDictItems = await db.select({ dictId: dictItems.dictId, value: dictItems.value }).from(dictItems);
  const existingDictItemKeys = new Set(existingDictItems.map((r) => `${r.dictId}:${r.value}`));
  const newDictItemRows = SEED_DICT_ITEMS.filter(
    ({ dictId, value }) => !existingDictItemKeys.has(`${dictId}:${value}`),
  ).map(({ dictId, label, value, color, sort, status }) => ({ dictId, label, value, color, sort, status }));
  if (newDictItemRows.length > 0) {
    await db
      .insert(dictItems)
      .values(newDictItemRows)
      .onConflictDoNothing({
        target: [dictItems.dictId, dictItems.value],
      });
    logger.info(`  ✔ Dict items seeded — ${newDictItemRows.length} new entries`);
  } else {
    logger.info('  ✔ Dict items up-to-date');
  }
}
