#!/usr/bin/env node
/**
 * 分层门禁（② Phase 4）：src/lib/** 不得 import src/services/**（静态、动态 import 与 re-export 均算）。
 * 存量违规以 scripts/layer-allowlist.json 登记（文件|specifier 粒度），只许减少不许增加：
 * - 出现不在白名单内的新违规 → exit 1；
 * - 白名单中已不存在的条目 → 仅告警提示用 --write 收窄（人确认后执行）；
 * - 无法静态分析的动态 import 直接失败，避免绕过门禁。
 *
 *   node scripts/verify-layers.mjs                  # 检查
 *   node scripts/verify-layers.mjs --write          # 按当前存量收窄白名单（只在消解违规时使用）
 *   node scripts/verify-layers.mjs --write --force  # 全量重写（新增条目须经评审）
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readModuleReferences } from './test-graph.mjs';

const serverRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const libDir = join(serverRoot, 'src/lib');
const allowlistFile = join(serverRoot, 'scripts/layer-allowlist.json');
const writeMode = process.argv.includes('--write');
const forceWrite = process.argv.includes('--force');
const COMMENT =
  'lib->services 存量白名单（只许减少）：node scripts/verify-layers.mjs --write 在消解违规后重生成。新增条目须经评审并附迁移计划。';

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && entry.name.endsWith('.ts') && !/\.(?:test|spec)\.ts$/.test(entry.name)) yield full;
  }
}

/** Windows 与 POSIX 共用同一份白名单：路径一律以 / 入库比对 */
const toPosix = (value) => value.split(sep).join('/');
const isServicesSpecifier = (spec) => /(^|\/)services(\/|$)/.test(spec);

function collectViolations() {
  const violations = new Set();
  const computed = [];
  for (const file of walk(libDir)) {
    const rel = toPosix(relative(serverRoot, file));
    const { specifiers, computedImport } = readModuleReferences(readFileSync(file, 'utf8'), file);
    if (computedImport) computed.push(rel);
    for (const spec of specifiers) {
      if (isServicesSpecifier(spec)) violations.add(`${rel}|${spec}`);
    }
  }
  return { violations: [...violations].sort(), computed };
}

const { violations: current, computed } = collectViolations();

if (computed.length) {
  console.error(
    `\n✖ 发现无法静态校验的动态 import（禁止，门禁无法确认目标层）：\n${computed.map((file) => `  - ${file}`).join('\n')}\n请改为字面量 import。`,
  );
  process.exit(1);
}

if (writeMode) {
  const existing = existsSync(allowlistFile)
    ? new Set(JSON.parse(readFileSync(allowlistFile, 'utf8')).violations ?? [])
    : null;
  const added = existing ? current.filter((v) => !existing.has(v)) : [];
  if (existing && added.length > 0 && !forceWrite) {
    console.error(
      `\n✖ --write 只允许收窄白名单，但当前有 ${added.length} 条新增违规：\n${added.map((v) => `  - ${v}`).join('\n')}\n如确需新增条目，请先评审，再用 --write --force 全量重写。`,
    );
    process.exit(1);
  }
  writeFileSync(allowlistFile, JSON.stringify({ $comment: COMMENT, violations: current }, null, 2) + '\n');
  console.log(`已写入白名单：${current.length} 条${existing ? `（原 ${existing.size} 条）` : ''}`);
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
  console.warn(
    `[verify-layers] 白名单有 ${stale.length} 条已消解，请运行 --write 收窄：\n${stale.map((v) => `  - ${v}`).join('\n')}`,
  );
}
if (added.length) {
  console.error(
    `\n✖ 检出 ${added.length} 条新增 lib->services 违规（禁止）：\n${added.map((v) => `  - ${v}`).join('\n')}\n请改走 lib/ports/** 端口，或在确属存量迁移时单独评审后放宽白名单。`,
  );
  process.exit(1);
}
console.log(`✔ 分层检查通过：lib->services 存量 ${current.length} 条（白名单 ${allowlist.size} 条），无新增违规`);
