// Verifies API-first startup and actual job pickup with a fresh local database.
import 'dotenv/config';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import postgres from 'postgres';

const compiled = process.argv.includes('--compiled');
const compiledHook = new URL('./compiled-workspace-hook.mjs', import.meta.url).href;
const entry = (path) =>
  compiled ? ['--import', compiledHook, `dist/${path}.js`] : ['--import', 'tsx', `src/${path}.ts`];
const API_PORT = Number(process.env.VERIFY_API_PORT ?? 3390);
const WORKER_PORT = Number(process.env.VERIFY_WORKER_PORT ?? 3391);
const SECOND_WORKER_PORT = WORKER_PORT + 1;
const ADMIN_USER = process.env.VERIFY_ADMIN_USER ?? 'admin';
const ADMIN_PASSWORD = process.env.VERIFY_ADMIN_PASSWORD ?? '123456';
const API = `http://127.0.0.1:${API_PORT}`;
const WORKER = `http://127.0.0.1:${WORKER_PORT}`;

const fallbackUrl = 'postgresql://postgres:postgres@localhost:5432/zenith_admin';
const appUrl = new URL(process.env.DATABASE_URL ?? fallbackUrl);
const bootstrapUrl = process.env.DATABASE_BOOTSTRAP_URL ? new URL(process.env.DATABASE_BOOTSTRAP_URL) : null;
const adminUrl = new URL(
  process.env.DATABASE_BOOTSTRAP_URL ??
    process.env.DATABASE_ADMIN_URL ??
    process.env.DATABASE_MIGRATION_URL ??
    appUrl.toString(),
);
const migrationUrl = new URL(
  process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_ADMIN_URL ?? adminUrl.toString(),
);
const databaseAdminUrl = new URL(process.env.DATABASE_ADMIN_URL ?? migrationUrl.toString());
for (const url of [appUrl, adminUrl, migrationUrl, databaseAdminUrl, ...(bootstrapUrl ? [bootstrapUrl] : [])]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('Split QA requires a local PostgreSQL server');
}
const database = 'zenith_split_qa_' + Date.now();
const withDatabase = (url) => {
  const endpoint = new URL(url.toString());
  endpoint.pathname = '/' + database;
  return endpoint.toString();
};
const scratch = await mkdtemp(join(tmpdir(), 'zenith-split-'));
const baseEnv = {
  ...process.env,
  NODE_ENV: 'development',
  MULTI_TENANT_MODE: 'true',
  LICENSE_MODE: 'off',
  LOG_CONSOLE_PRETTY: 'false',
  DATABASE_URL: withDatabase(appUrl),
  DATABASE_MIGRATION_URL: withDatabase(migrationUrl),
  DATABASE_ADMIN_URL: withDatabase(databaseAdminUrl),
  ...(bootstrapUrl ? { DATABASE_BOOTSTRAP_URL: withDatabase(bootstrapUrl) } : {}),
  REDIS_KEY_PREFIX: database + ':',
  LOG_DIR: join(scratch, 'logs'),
  CMS_STATIC_ROOT: join(scratch, 'cms'),
  STORAGE_SHARED: 'true',
  STORAGE_ROOT: join(scratch, 'files'),
};
delete baseEnv.NODE_OPTIONS;
delete baseEnv.VSCODE_INSPECTOR_OPTIONS;
const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => undefined });
let databaseCreated = false;

const children = [];
function start(label, env) {
  const child = spawn(process.execPath, entry('index'), {
    env: { ...baseEnv, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tag = (chunk) =>
    chunk
      .toString()
      .trimEnd()
      .split('\n')
      .map((line) => `[${label}] ${line}`)
      .join('\n');
  child.stdout.on('data', (c) => process.stdout.write(`${tag(c)}\n`));
  child.stderr.on('data', (c) => process.stderr.write(`${tag(c)}\n`));
  children.push(child);
  return child;
}

/** Wait for the owned processes to exit before dropping the isolated database. */
async function stopAll() {
  const alive = children.filter((child) => child.exitCode === null && child.signalCode === null);
  for (const child of alive) child.kill('SIGTERM');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && alive.some((child) => child.exitCode === null && child.signalCode === null)) {
    await sleep(200);
  }
  for (const child of alive) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

async function waitFor(url, predicate, timeoutMs = 60_000, headers = undefined) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, headers ? { headers } : undefined);
      const body = await res.json().catch(() => null);
      if (predicate(res, body)) return body;
      last = `${res.status} ${JSON.stringify(body)?.slice(0, 200)}`;
    } catch (err) {
      last = err.message;
    }
    await sleep(1000);
  }
  throw new Error(`等待 ${url} 超时：${last}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
  console.log(`  ✔ ${message}`);
}

async function main() {
  await admin.unsafe('create database "' + database + '"');
  databaseCreated = true;
  for (const script of ['db/migrate', 'db/seed']) {
    const result = spawnSync(process.execPath, entry(script), { stdio: 'inherit', env: baseEnv });
    if (result.status !== 0) throw new Error('QA database setup failed: ' + script);
  }

  const apiStarted = performance.now();
  start('api', { ZENITH_ROLES: 'api', PORT: String(API_PORT) });
  const apiReady = await waitFor(
    API + '/api/health/readyz',
    (res, body) => res.ok && body?.data?.ready === true,
    90_000,
  );
  assert(JSON.stringify(apiReady.data.roles) === '["api"]', 'API-only process is ready');
  assert(apiReady.data.checks.workers === 'degraded', 'API is ready before workers exist');
  const apiReadyMs = Math.round(performance.now() - apiStarted);

  const login = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
  });
  const loginBody = await login.json();
  if (login.status !== 200 || loginBody.code !== 0) {
    throw new Error(
      `登录失败（${login.status}）：${loginBody.message ?? ''}。可用 VERIFY_ADMIN_USER / VERIFY_ADMIN_PASSWORD 指定账号`,
    );
  }
  const accessToken = loginBody.data?.token?.accessToken;
  if (!accessToken) throw new Error('登录响应缺少 accessToken（账号可能启用了 MFA，请换一个未启用 MFA 的管理员）');
  const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const submit = await fetch(`${API}/api/task-demo/submit`, {
    method: 'POST',
    headers: { ...headers, 'idempotency-key': randomUUID() },
    body: JSON.stringify({ taskType: 'demo-batch', totalItems: 5, itemDelayMs: 50 }),
  });
  const submitted = await submit.json();
  if (submit.status !== 200 || submitted.code !== 0)
    throw new Error(`提交演示任务失败：${submitted.message ?? submit.status}`);
  const taskId = submitted.data.id;
  console.log(`  已提交任务 #${taskId}`);

  const pending = await waitFor(API + '/api/async-tasks/' + taskId, (res) => res.ok, 15_000, headers);
  assert(pending.data.status === 'pending', 'API persisted the task without consuming the shared queue');

  const suffix = String(Date.now()).slice(-8);
  const tenantCode = `split_qa_${suffix}`;
  const tenantAdmin = `split_admin_${suffix}`;
  const tenantPassword = 'SplitQa123456';
  const tenantCreated = await fetch(`${API}/api/tenants`, {
    method: 'POST',
    headers: { ...headers, 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      name: `Split QA ${suffix}`,
      code: tenantCode,
      adminUsername: tenantAdmin,
      adminPassword: tenantPassword,
    }),
  }).then((res) => res.json());
  if (tenantCreated.code !== 0) throw new Error(`创建租户失败：${tenantCreated.message}`);
  const tenantId = tenantCreated.data.id;
  const tenantLogin = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenantCode, username: tenantAdmin, password: tenantPassword }),
  }).then((res) => res.json());
  const tenantToken = tenantLogin.data?.token?.accessToken;
  if (tenantLogin.code !== 0 || !tenantToken) throw new Error(`租户管理员登录失败：${tenantLogin.message}`);
  const tenantHeaders = { authorization: `Bearer ${tenantToken}`, 'content-type': 'application/json' };
  const tenantSubmit = await fetch(`${API}/api/task-demo/submit`, {
    method: 'POST',
    headers: { ...tenantHeaders, 'idempotency-key': randomUUID() },
    body: JSON.stringify({ taskType: 'demo-batch', totalItems: 3, itemDelayMs: 30 }),
  }).then((res) => res.json());
  if (tenantSubmit.code !== 0) throw new Error(`租户提交任务失败：${tenantSubmit.message}`);
  const tenantTaskId = tenantSubmit.data.id;
  const tenantPending = await waitFor(
    API + '/api/async-tasks/' + tenantTaskId,
    (res, body) => res.ok && body?.data?.status === 'pending',
    15_000,
    tenantHeaders,
  );
  assert(tenantPending.data.tenantId === tenantId, 'tenant task is persisted with the authenticated tenant ownership');

  const workersStarted = performance.now();
  start('worker-a', { ZENITH_ROLES: 'worker', WORKER_HEALTH_PORT: String(WORKER_PORT) });
  start('worker-b', { ZENITH_ROLES: 'worker', WORKER_HEALTH_PORT: String(SECOND_WORKER_PORT) });
  const workerStartupMs = await Promise.all(
    [WORKER, 'http://127.0.0.1:' + SECOND_WORKER_PORT].map(async (url) => {
      const ready = await waitFor(url + '/readyz', (res, body) => res.ok && body?.data?.ready === true, 90_000);
      assert(JSON.stringify(ready.data.roles) === '["worker"]', 'Worker-only process is ready');
      assert((await fetch(url + '/api/auth/me')).status === 404, 'Worker exposes no business routes');
      return Math.round(performance.now() - workersStarted);
    }),
  );
  const health = await waitFor(
    API + '/api/health',
    (res, body) => res.ok && body?.data?.checks?.workers === 'ok',
    30_000,
  );
  assert(health.data.checks.wsFanout === 'ok', 'API subscribed to WebSocket fan-out');
  const metrics = await (await fetch(WORKER + '/metrics')).text();
  assert(metrics.includes('process_role="worker"'), 'Worker metrics include role label');

  const done = await waitFor(
    API + '/api/async-tasks/' + taskId,
    (res, body) => res.ok && ['success', 'failed', 'cancelled'].includes(body?.data?.status),
    60_000,
    headers,
  );
  assert(
    done.data.status === 'success' && done.data.attempts === 1,
    'one Worker completed the submitted task in one attempt',
  );
  const tenantDone = await waitFor(
    API + '/api/async-tasks/' + tenantTaskId,
    (res, body) => res.ok && ['success', 'failed', 'cancelled'].includes(body?.data?.status),
    60_000,
    tenantHeaders,
  );
  assert(
    tenantDone.data.status === 'success' && tenantDone.data.attempts === 1 && tenantDone.data.tenantId === tenantId,
    'one Worker completed the tenant-scoped task under its own RLS context',
  );
  console.log(
    JSON.stringify({
      apiReadyMs,
      workerStartupMs,
      taskId,
      taskStatus: done.data.status,
      tenantTaskId,
      tenantTaskStatus: tenantDone.data.status,
      tenantId,
    }),
  );
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await stopAll();
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
  }
  if (databaseCreated) await admin.unsafe('drop database "' + database + '" with (force)');
  await admin.end({ timeout: 5 });
}
