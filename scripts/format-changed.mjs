#!/usr/bin/env node
/**
 * 使用 oxfmt 格式化 / 检查本次变更的文件。
 *
 * 存量代码尚未全量迁移到 oxfmt，且行数门禁不允许大文件被格式化撑大，
 * 因此新增与修改的文件按增量接入；全仓格式化请显式运行 `pnpm run format:all`。
 *
 * 用法：
 *   node scripts/format-changed.mjs           # 格式化相对 HEAD 有变更的文件与未跟踪文件
 *   node scripts/format-changed.mjs --check   # 只检查是否已格式化（CI 可用）
 *   node scripts/format-changed.mjs --base origin/master # 指定比较基线
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const oxfmtBin = join(root, 'node_modules', 'oxfmt', 'bin', 'oxfmt');

const SUPPORTED_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.json',
  '.jsonc',
  '.json5',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.yaml',
  '.yml',
]);

/** 与 .oxfmtrc.json 的 ignorePatterns 保持同步（仅覆盖路径级忽略）。 */
const IGNORED_PATHS = [
  'pnpm-lock.yaml',
  'docs/',
  '.agents/',
  'output/',
  'dist/',
  'packages/web/public/',
  'packages/web/src/components/icons/generated/',
  'packages/server/drizzle/meta/',
];

const args = process.argv.slice(2);
const check = args.includes('--check');
const baseIndex = args.indexOf('--base');
const base = baseIndex >= 0 ? args[baseIndex + 1] : process.env.FORMAT_BASE;

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function collectChangedFiles() {
  const output = new Set();
  if (base) {
    for (const line of git(['diff', '--name-only', '--diff-filter=ACMR', '--no-renames', base]).split(/\r?\n/)) {
      if (line.trim()) output.add(line.trim());
    }
  } else {
    for (const line of git(['diff', '--name-only', '--diff-filter=ACMR', '--no-renames', 'HEAD']).split(/\r?\n/)) {
      if (line.trim()) output.add(line.trim());
    }
  }
  for (const line of git(['ls-files', '--others', '--exclude-standard']).split(/\r?\n/)) {
    if (line.trim()) output.add(line.trim());
  }
  return [...output];
}

function isSupported(file) {
  const posix = relative(root, join(root, file)).split(sep).join('/');
  if (IGNORED_PATHS.some((path) => (path.endsWith('/') ? posix.startsWith(path) : posix === path))) return false;
  if (posix.split('/').some((segment) => segment === 'dist' || segment === 'node_modules')) return false;
  const dot = posix.lastIndexOf('.');
  if (dot < 0) return false;
  return SUPPORTED_EXTENSIONS.has(posix.slice(dot).toLowerCase());
}

const files = collectChangedFiles()
  .filter((file) => existsSync(join(root, file)) && isSupported(file))
  .sort();

if (files.length === 0) {
  console.log('No changed files to format.');
  process.exit(0);
}

const result = spawnSync(
  process.execPath,
  [oxfmtBin, check ? '--check' : '--write', '--no-error-on-unmatched-pattern', ...files],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
