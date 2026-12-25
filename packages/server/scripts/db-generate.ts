/**
 * 包装 `drizzle-kit generate`：为本次生成的租户表迁移自动补齐
 * `FORCE ROW LEVEL SECURITY`，并校验 `ENABLE RLS` / 策略是否齐全。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { postprocessGeneratedMigration } from '../src/db/migration-rls';

interface DrizzleJournal {
  entries: Array<{ idx: number; tag: string }>;
}

interface RlsClassification {
  inheritedTenantTables: string[];
}

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DRIZZLE_DIR = join(SERVER_ROOT, 'drizzle');
const JOURNAL_PATH = join(DRIZZLE_DIR, 'meta', '_journal.json');
const CLASSIFICATION_PATH = join(SERVER_ROOT, 'src', 'db', 'rls-table-classification.json');

function readJournal(): DrizzleJournal {
  return JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')) as DrizzleJournal;
}

function runDrizzleKit(args: string[]): number {
  const localBin = join(SERVER_ROOT, 'node_modules', 'drizzle-kit', 'bin.cjs');
  const result = existsSync(localBin)
    ? spawnSync(process.execPath, [localBin, 'generate', ...args], { cwd: SERVER_ROOT, stdio: 'inherit' })
    : spawnSync('pnpm', ['exec', 'drizzle-kit', 'generate', ...args], {
        cwd: SERVER_ROOT,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main(): void {
  const args = process.argv.slice(2);
  const previousTags = new Set(readJournal().entries.map((entry) => entry.tag));
  const status = runDrizzleKit(args);
  if (status !== 0) {
    process.exit(status);
  }

  const createdEntries = readJournal()
    .entries.filter((entry) => !previousTags.has(entry.tag))
    .sort((left, right) => left.idx - right.idx);
  if (createdEntries.length === 0) return;

  const inheritedTables = new Set(
    (JSON.parse(readFileSync(CLASSIFICATION_PATH, 'utf8')) as RlsClassification).inheritedTenantTables,
  );
  for (const entry of createdEntries) {
    const filePath = join(DRIZZLE_DIR, `${entry.tag}.sql`);
    const source = readFileSync(filePath, 'utf8');
    const result = postprocessGeneratedMigration(source, { inheritedTables });
    if (result.appendedTables.length === 0) continue;
    writeFileSync(filePath, result.sql, 'utf8');
    console.log(
      `[db:generate] 已为 ${result.appendedTables.length} 张租户表补充 FORCE ROW LEVEL SECURITY：${result.appendedTables.join(', ')}`,
    );
  }
}

try {
  main();
} catch (error) {
  console.error(`[db:generate] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
