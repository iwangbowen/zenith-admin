import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import postgres from 'postgres';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({
  options: {
    prepare: { type: 'boolean' },
    runs: { type: 'string', default: '3' },
    output: { type: 'string' },
    revision: { type: 'string' },
    role: { type: 'string', multiple: true },
    port: { type: 'string' },
    'skip-warmup': { type: 'boolean' },
  },
});
const runs = Number(values.runs);
const roles = values.role ?? ['api', 'worker', 'all'];
const databaseName = process.env.ZENITH_PERF_DATABASE ?? 'zenith_perf_20261218';
if (!/^zenith_perf_[a-z0-9_]+$/.test(databaseName)) throw new Error('A disposable zenith_perf_* database is required');
if (!Number.isSafeInteger(runs) || runs < 1 || roles.some((role) => !['api', 'worker', 'all'].includes(role))) {
  throw new Error('Specify positive runs and valid roles');
}
process.loadEnvFile(join(root, '.env'));
const databaseUrl = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname))
  throw new Error('Use a local PostgreSQL instance');

/** 取一个本机空闲端口；Windows 上硬编码端口可能落在系统保留区间。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}
async function resolvePorts() {
  if (values.port !== undefined) {
    const apiPort = Number(values.port);
    if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535)
      throw new Error('--port must be a valid TCP port');
    return { apiPort, workerPort: apiPort < 65535 ? apiPort + 1 : apiPort - 1 };
  }
  for (;;) {
    const apiPort = await freePort();
    const workerPort = await freePort();
    if (workerPort !== apiPort) return { apiPort, workerPort };
  }
}
const { apiPort, workerPort } = await resolvePorts();
const adminUrl = new URL('/postgres', databaseUrl);
databaseUrl.pathname = `/${databaseName}`;
const artifactRoot = join(tmpdir(), databaseName);
await mkdir(artifactRoot, { recursive: true });
// 单机同目录运行 API / Worker 角色：显式声明共享存储，避免 Worker 启动自检拒绝本地存储
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl.toString(),
  NODE_ENV: 'development',
  CMS_STATIC_ROOT: join(artifactRoot, 'cms'),
  REDIS_KEY_PREFIX: `${databaseName}:`,
  LOG_DIR: join(artifactRoot, 'logs'),
  PORT: String(apiPort),
  WORKER_HEALTH_PORT: String(workerPort),
  STORAGE_SHARED: 'true',
};
delete env.NODE_OPTIONS;
delete env.VSCODE_INSPECTOR_OPTIONS;

function runSource(source, extraEnv, stdio = 'inherit') {
  const child = spawn(process.execPath, ['--import', 'tsx', source], {
    cwd: root,
    env: { ...env, ...extraEnv },
    stdio,
    windowsHide: true,
  });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
  return { child, exit };
}

if (values.prepare) {
  const sql = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  try {
    const [existing] = await sql`select 1 from pg_database where datname = ${databaseName}`;
    if (!existing) await sql`create database ${sql(databaseName)}`;
  } finally {
    await sql.end();
  }
  const { exit } = runSource('src/db/migrate.ts');
  if ((await exit) !== 0) throw new Error('Benchmark database migration failed');
}

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    await response.arrayBuffer();
    return response.ok;
  } catch {
    return false;
  }
}

async function sample(role) {
  const base = role === 'worker' ? `http://127.0.0.1:${workerPort}` : `http://127.0.0.1:${apiPort}/api/health`;
  if (await probe(`${base}/livez`)) throw new Error('Benchmark port is occupied');
  const started = performance.now();
  const { child, exit } = runSource('src/index.ts', { ZENITH_ROLES: role }, ['ignore', 'pipe', 'pipe']);
  let tail = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      tail = (tail + chunk).slice(-8000);
    });
  }
  let liveMs;
  let applicationStarted = false;
  try {
    while (performance.now() - started < 300_000) {
      if (child.exitCode !== null) throw new Error(`Startup exited (${child.exitCode}) for ${role}`);
      if (liveMs === undefined && (await probe(`${base}/livez`))) liveMs = Math.round(performance.now() - started);
      if (liveMs !== undefined && !applicationStarted) applicationStarted = await probe(`${base}/startupz`);
      if (applicationStarted && (await probe(`${base}/readyz`)))
        return { liveMs, readyMs: Math.round(performance.now() - started) };
      await delay(40);
    }
    throw new Error(`Startup timed out for ${role} (liveMs=${liveMs ?? 'unavailable'})`);
  } catch (error) {
    await writeFile(join(artifactRoot, `startup-${role}-failure.log`), tail, 'utf8');
    throw error;
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
  }
}

const results = [];
for (const role of roles) {
  const warmup = values['skip-warmup'] ? undefined : await sample(role);
  const samples = [];
  for (let index = 0; index < runs; index++) {
    samples.push(await sample(role));
    console.log(role, samples.at(-1));
  }
  results.push({ role, warmup, samples });
}
if (values.output)
  await writeFile(
    values.output,
    `${JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        revision: values.revision,
        node: process.version,
        warmupsPerRole: values['skip-warmup'] ? 0 : 1,
        pollIntervalMs: 40,
        ports: { api: apiPort, worker: workerPort },
        results,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
