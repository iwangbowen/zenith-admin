#!/usr/bin/env node
/**
 * 分层门禁（② Phase 4）：src/lib/** 不得 import src/services/**（静态与动态 import 均算）。
 * 存量违规以 scripts/layer-allowlist.json 登记（文件|specifier 粒度），只许减少不许增加：
 * - 出现不在白名单内的新违规 → exit 1；
 * - 白名单中已不存在的条目 → 仅告警提示用 --write 收窄（人确认后执行）。
 *
 *   node scripts/verify-layers.mjs           # 检查
 *   node scripts/verify-layers.mjs --write   # 按当前存量重写白名单（仅在消解违规时使用）
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const libDir = join(serverRoot, 'src/lib');
const allowlistFile = join(serverRoot, 'scripts/layer-allowlist.json');
const writeMode = process.argv.includes('--write');

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) yield full;
  }
}

const SPECIFIER_RE = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

function collectViolations() {
  const violations = new Set();
  for (const file of walk(libDir)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(SPECIFIER_RE)) {
      const spec = match[1];
      if (spec.includes('/services/') || spec.startsWith('../services/') || spec.startsWith('../../services/')) {
        violations.add(`${relative(serverRoot, file)}|${spec}`);
      }
    }
  }
  return [...violations].sort();
}

const current = collectViolations();

if (writeMode) {
  writeFileSync(allowlistFile, JSON.stringify({ $comment: 'lib->services 存量白名单（只许减少）：node scripts/verify-layers.mjs --write 在消解违规后重生成。新增条目须经评审并附迁移计划。', violations: current }, null, 2) + '\n');
  console.log(`已写入白名单：${current.length} 条`);
  process.exit(0);
}

if (!existsSync(allowlistFile)) {
  console.error(`缺少白名单 ${allowlistFile}：先运行 node scripts/verify-layers.mjs --write`);
  process.exit(2);
}
const allowlist = new Set(JSON.parse(readFileSync(allowlistFile, 'utf8')).violations ?? []);
const added = current.filter((v) => !allowlist.has(v));
const stale = [...allowlist].filter((v) => !current.includes(v));
if (stale.length) {
  console.warn(`[verify-layers] 白名单有 ${stale.length} 条已消解，请运行 --write 收窄：\n${stale.map((v) => `  - ${v}`).join('\n')}`);
}
if (added.length) {
  console.error(`\n✖ 检出 ${added.length} 条新增 lib->services 违规（禁止）：\n${added.map((v) => `  - ${v}`).join('\n')}\n请改走 lib/ports/** 端口，或在确属存量迁移时单独评审后放宽白名单。`);
  process.exit(1);
}
console.log(`✔ 分层检查通过：lib->services 存量 ${current.length} 条（白名单 ${allowlist.size} 条），无新增违规`);
