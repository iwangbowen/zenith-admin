// 种子数据快速路径：源码指纹未变化时跳过完整 seed，避免每次开发启动重复加载种子模块图。
//
// 指纹覆盖服务端与共享包源码（排除测试/类型检查文件）；执行 seed 成功后写入 system_runtime_state
// 的 `seed:fingerprint` 键。`pnpm run db:seed` 走 force 强制重跑，`pnpm run dev` 走 ensure。
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postgres from 'postgres';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..', '..');
const FINGERPRINT_KEY = 'seed:fingerprint';
const FINGERPRINT_ROOTS = [path.join(SERVER_ROOT, 'src'), path.join(REPO_ROOT, 'packages', 'shared', 'src')];

const mode = process.argv[2] ?? 'ensure';
if (!['ensure', 'force', 'record'].includes(mode)) {
  console.error(`Usage: node scripts/seed-state.mjs [ensure|force|record]`);
  process.exit(2);
}

if (!process.env.DATABASE_URL) {
  const envFile = path.join(SERVER_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

function listSourceFiles(directory) {
  const results = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.test.ts') &&
        !entry.name.endsWith('.spec.ts') &&
        !entry.name.endsWith('.typecheck.ts')
      ) {
        results.push(abs);
      }
    }
  };
  walk(directory);
  return results;
}

function computeFingerprint() {
  const files = FINGERPRINT_ROOTS.flatMap(listSourceFiles)
    .map((abs) => path.relative(SERVER_ROOT, abs).replaceAll('\\', '/'))
    .sort();
  const hash = createHash('sha256');
  for (const rel of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(path.join(SERVER_ROOT, rel)));
    hash.update('\0');
  }
  return { fingerprint: hash.digest('hex'), files: files.length };
}

async function withDb(fn) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL 未配置，无法检查 seed 状态');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

async function readStoredFingerprint() {
  try {
    return await withDb(async (sql) => {
      const [row] = await sql`
        select value->>'fingerprint' as fingerprint
        from system_runtime_state
        where key = ${FINGERPRINT_KEY}
        limit 1
      `;
      return typeof row?.fingerprint === 'string' ? row.fingerprint : null;
    });
  } catch {
    // 未迁移 / 表不存在时按未记录处理，让 seed 正常执行并暴露真正的问题
    return null;
  }
}

async function recordFingerprint(fingerprint, files) {
  await withDb(async (sql) => {
    await sql`
      insert into system_runtime_state (key, value)
      values (${FINGERPRINT_KEY}, ${sql.json({ fingerprint, files })}::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()
    `;
  });
}

function runSeed() {
  const result = spawnSync('tsx src/db/seed.ts', { cwd: SERVER_ROOT, stdio: 'inherit', env: process.env, shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const { fingerprint, files } = computeFingerprint();

if (mode === 'record') {
  try {
    await recordFingerprint(fingerprint, files);
  } catch (err) {
    console.warn(`[seed] 记录指纹失败（不影响已完成的 seed）：${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(0);
}

if (mode === 'ensure') {
  const stored = await readStoredFingerprint();
  if (stored === fingerprint) {
    console.log(`[seed] 种子源码未变化，跳过 seed（${fingerprint.slice(0, 12)}）`);
    process.exit(0);
  }
}

runSeed();
try {
  await recordFingerprint(fingerprint, files);
  console.log(`[seed] 已记录种子指纹（${fingerprint.slice(0, 12)}，${files} 个源文件）`);
} catch (err) {
  console.warn(`[seed] 记录指纹失败（不影响使用）：${err instanceof Error ? err.message : String(err)}`);
}
process.exit(0);
