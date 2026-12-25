import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface DrizzleJournal {
  entries: Array<{ idx: number; tag: string }>;
}

/** 按 `meta/_journal.json` 顺序读取全部迁移 SQL。 */
export function readMigrationSqlFiles(directory: URL | string): string[] {
  const root = typeof directory === 'string' ? directory : fileURLToPath(directory);
  const journal = JSON.parse(readFileSync(join(root, 'meta', '_journal.json'), 'utf8')) as DrizzleJournal;
  return [...journal.entries]
    .sort((left, right) => left.idx - right.idx)
    .map((entry) => readFileSync(join(root, `${entry.tag}.sql`), 'utf8'));
}
