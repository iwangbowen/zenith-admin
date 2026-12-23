import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import postgres from 'postgres';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:3300' },
    sizes: { type: 'string', default: '100,1000,2000' },
    output: { type: 'string' },
    revision: { type: 'string' },
  },
});
const base = new URL(values.url);
const sizes = values.sizes.split(',').map(Number);
if (sizes.some((count) => !Number.isSafeInteger(count) || count < 1 || count > 10_000))
  throw new Error('sizes must be between 1 and 10000');
const password = process.env.ZENITH_PERF_PASSWORD;
if (!password) throw new Error('Set ZENITH_PERF_PASSWORD for the benchmark account');
process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
const db = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
let token;

async function request(path, init = {}, allowMissing = false) {
  const headers = new Headers(init.headers);
  if (token) headers.set('authorization', `Bearer ${token}`);
  const response = await fetch(new URL(path, base), { ...init, headers, signal: AbortSignal.timeout(20_000) });
  if (allowMissing && response.status === 404) return;
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path} failed (HTTP ${response.status})`);
  if (response.status === 204) return;
  const result = await response.json();
  if (result.code !== 0) throw new Error(`${path} returned application code ${result.code}`);
  return result.data;
}

function post(path, body) {
  return request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function benchmark(rows) {
  const slug = `zenith-perf-${randomUUID().slice(0, 8)}`;
  const csv = [
    '字典编码,项标签,项值',
    ...Array.from({ length: rows }, (_, i) => `common_status,基准行 ${i + 1},${slug}-${i + 1}`),
  ].join('\r\n');
  const upload = new FormData();
  upload.set('visibility', 'restricted');
  upload.set('file', new Blob([csv], { type: 'text/csv' }), `${slug}.csv`);
  const [file] = await request('/api/files/upload', { method: 'POST', body: upload });
  let task;
  try {
    task = await post('/api/import-jobs', { entity: 'platform.dict-items', fileId: file.id, dryRun: true });
    const timeout = performance.now() + 300_000;
    const taskPath = `/api/async-tasks/${task.id}`;
    while (task.status === 'pending' || task.status === 'running') {
      if (performance.now() > timeout) throw new Error(`Preview ${task.id} exceeded the benchmark time limit`);
      await delay(300);
      task = await request(taskPath);
    }
    if (task.status !== 'success' || task.processedCount !== rows || task.failedCount !== 0) {
      throw new Error(
        `Preview ${task.id} returned ${task.status}, ${task.processedCount} processed, ${task.failedCount} failed`,
      );
    }
    const [timing] = await db`select queue_lane as lane,
      extract(epoch from (started_at - created_at))::float * 1000 as "queueMs",
      extract(epoch from (completed_at - started_at))::float * 1000 as "runMs"
      from async_tasks where id = ${task.id}`;
    if (!timing || timing.runMs === null) throw new Error('Task timing was unavailable in the API database');
    return { rows, ...timing };
  } finally {
    if (task && (task.status === 'running' || task.status === 'pending')) {
      await request(`/api/async-tasks/${task.id}/cancel`, { method: 'POST' });
      await delay(1000);
    }
    try {
      if (task) await request(`/api/async-tasks/${task.id}`, { method: 'DELETE' });
    } finally {
      await request(`/api/files/${file.id}`, { method: 'DELETE' }, true);
    }
  }
}

try {
  const result = await post('/api/auth/login', { username: process.env.ZENITH_PERF_USERNAME ?? 'admin', password });
  token = result?.token?.accessToken;
  if (!token) throw new Error('Benchmark login requires a normal access token');
  const samples = [];
  for (const rows of sizes) {
    samples.push(await benchmark(rows));
    console.log(samples.at(-1));
  }
  if (values.output)
    await writeFile(
      values.output,
      `${JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          revision: values.revision,
          base: base.origin,
          node: process.version,
          mode: 'preview',
          samples,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
} finally {
  try {
    if (token) await request('/api/auth/logout', { method: 'POST' });
  } finally {
    await db.end();
  }
}
