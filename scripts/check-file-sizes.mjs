#!/usr/bin/env node
/**
 * 文件行数门禁（③ Phase 3）：packages/{web,server,shared}/src 下非测试 .ts/.tsx 超过上限（600 行）
 * 必须登记在 grandfather 名单内，且名单内文件不得再变大。存量清单用 --write 生成（只能收窄）：
 *
 *   node scripts/check-file-sizes.mjs           # 检查（CI/本地 lint）
 *   node scripts/check-file-sizes.mjs --write   # 按当前存量重写名单（仅消解后收窄；新增超限条目拒绝）
 *
 * 名单文件：scripts/file-size-grandfather.json（路径 → 登记时行数上限）。
 * 已登记文件行数增加同样失败，迫使改动同时推进拆分或就地缩减。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const policyFile = join(root, 'scripts/file-size-grandfather.json');
const LIMIT = 600;
const ROOTS = ['packages/web/src', 'packages/server/src', 'packages/shared/src', 'packages/analytics-sdk/src'];

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist'].includes(entry.name)) yield* walk(full);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    )
      yield full;
  }
}

/** 按逻辑行数统计：末尾换行不额外计一行，空文件为 0 行。 */
function countLines(source) {
  return source ? source.split('\n').length - (source.endsWith('\n') ? 1 : 0) : 0;
}

function collectOverLimit() {
  const over = new Map();
  for (const rel of ROOTS) {
    for (const file of walk(join(root, rel))) {
      const lines = countLines(readFileSync(file, 'utf8'));
      if (lines > LIMIT) over.set(relative(root, file).replaceAll('\\', '/'), lines);
    }
  }
  return over;
}

const current = collectOverLimit();
const writeMode = process.argv.includes('--write');

if (writeMode) {
  const hasPrev = existsSync(policyFile);
  const prev = hasPrev ? (JSON.parse(readFileSync(policyFile, 'utf8')).files ?? {}) : {};
  const added = hasPrev ? [...current.keys()].filter((k) => !(k in prev)) : [];
  const grew = [...current.entries()].filter(([k, n]) => k in prev && n > prev[k]);
  if (added.length || grew.length) {
    console.error(
      `拒绝写入：新增超限 ${added.join(', ') || '无'}；已登记文件增大 ${grew.map(([k, n]) => `${k} ${prev[k]}→${n}`).join(', ') || '无'}。先拆分再 --write 收窄。`,
    );
    process.exit(1);
  }
  const files = Object.fromEntries([...current.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  writeFileSync(
    policyFile,
    JSON.stringify(
      {
        $comment: `超过 ${LIMIT} 行的存量文件祖父名单（只能收窄）：check-file-sizes.mjs --write 在拆分消解后更新；新增超限或已登记文件增大均失败。`,
        limit: LIMIT,
        files,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`已写入祖父名单：${Object.keys(files).length} 个文件`);
  process.exit(0);
}

if (!existsSync(policyFile)) {
  console.error(`缺少名单文件 ${policyFile}：先运行 node scripts/check-file-sizes.mjs --write`);
  process.exit(2);
}
const grandfather = JSON.parse(readFileSync(policyFile, 'utf8')).files ?? {};
const failures = [];
for (const [file, lines] of current) {
  if (!(file in grandfather)) failures.push(`${file}：${lines} 行（超过 ${LIMIT}，未登记）`);
  else if (lines > grandfather[file])
    failures.push(`${file}：${lines} 行 > 登记上限 ${grandfather[file]}（已登记文件不得增大，请拆分）`);
}
if (failures.length) {
  console.error(`\n✖ 文件行数门禁失败（上限 ${LIMIT} 行）：\n${failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(
  `✔ 文件行数检查通过：超限存量 ${current.size} 个文件均在祖父名单内（${Object.keys(grandfather).length} 条）`,
);
