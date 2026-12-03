import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readMigration = (path: string) => readFileSync(new URL(`../../drizzle/${path}`, import.meta.url), 'utf8');
const baseline = readMigration('0000_baseline.sql');
const extensions = readMigration('0001_extensions.sql');

describe('空库迁移基准', () => {
  it('以 v3.56.0 的末条迁移时间戳接续已完成的数据库', () => {
    const journal = JSON.parse(readMigration('meta/_journal.json')) as {
      entries: { tag: string; when: number }[];
    };
    const previousChainEnd = 1796196765733; // v3.56.0 的 0018_member_vip_fulfillment

    expect(journal.entries.slice(0, 2)).toMatchObject([
      { tag: '0000_baseline', when: previousChainEnd - 1 },
      { tag: '0001_extensions', when: previousChainEnd },
    ]);
  });

  it.each([
    ['iot_telemetry', 'reported_at'],
    ['drive_activities', 'created_at'],
    ['drive_share_access_logs', 'created_at'],
  ])('%s 直接创建 RANGE 父表，扩展迁移只初始化子分区', (table, column) => {
    const statement = baseline.match(new RegExp(`CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\)[^;]*;`, 'g'));
    expect(statement).toHaveLength(1);
    expect(statement?.[0]).toContain(`PARTITION BY RANGE ("${column}")`);
    expect(extensions).not.toMatch(new RegExp(`(?:DROP TABLE(?: IF EXISTS)?|CREATE TABLE) "${table}"`));
    expect(extensions).toContain(`PARTITION OF "${table}"`);
  });

  it('trigram 扩展先于依赖它的索引创建', () => {
    const extensionIndex = baseline.indexOf('CREATE EXTENSION IF NOT EXISTS pg_trgm;');
    expect(extensionIndex).toBeGreaterThanOrEqual(0);
    expect(baseline.indexOf('gin_trgm_ops')).toBeGreaterThan(extensionIndex);
  });

  it('设置修订的不可变保护随基线安装', () => {
    expect(extensions).toContain('CREATE OR REPLACE FUNCTION protect_settings_revision()');
    expect(extensions).toMatch(/CREATE TRIGGER system_settings_revisions_immutable BEFORE UPDATE OR DELETE ON system_settings_revisions\s+FOR EACH ROW EXECUTE FUNCTION protect_settings_revision\(\)/);
  });

  it('唯一索引先于引用其列的外键创建', () => {
    const firstForeignKey = baseline.search(/ALTER TABLE [^;]+ FOREIGN KEY/);
    expect(firstForeignKey).toBeGreaterThan(0);
    for (const index of baseline.matchAll(/CREATE UNIQUE INDEX/g)) {
      expect(index.index).toBeLessThan(firstForeignKey);
    }
  });
});
