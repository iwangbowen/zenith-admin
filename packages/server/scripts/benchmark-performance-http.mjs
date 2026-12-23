import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:3300' },
    output: { type: 'string' },
    runs: { type: 'string', default: '30' },
    revision: { type: 'string' },
    scenario: { type: 'string', multiple: true },
    'report-id': { type: 'string' },
    'report-widget': { type: 'string' },
  },
});
const base = new URL(values.url);
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('runs must be a positive integer');
const password = process.env.ZENITH_PERF_PASSWORD;
if (!password) throw new Error('Set ZENITH_PERF_PASSWORD for the benchmark account');

const scenarios = [
  ['dashboard-stats', '/api/dashboard/stats'],
  ['dashboard-charts', '/api/dashboard/charts'],
  ['approval-pending', '/api/workflows/instances/pending-mine?page=1&pageSize=10'],
  ['analytics-path', '/api/analytics/path?days=30&limit=50'],
];
if (values['report-id']) {
  if (!/^\d+$/.test(values['report-id']) || !values['report-widget'])
    throw new Error('Provide a dashboard id and widget id');
  const path = `/api/report/dashboards/${values['report-id']}/data?mode=auto`;
  scenarios.push(['report-all', path, { filters: {} }]);
  scenarios.push(['report-widget', path, { filters: {}, widgetIds: [values['report-widget']] }]);
}
const chosen = values.scenario ? scenarios.filter(([name]) => values.scenario.includes(name)) : scenarios;
if (!chosen.length) throw new Error('No scenarios selected');

const login = await fetch(new URL('/api/auth/login', base), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: process.env.ZENITH_PERF_USERNAME ?? 'admin', password }),
  signal: AbortSignal.timeout(10_000),
});
const { data } = await login.json();
const token = data?.token?.accessToken;
if (!login.ok || !token) throw new Error(`Benchmark login failed (HTTP ${login.status})`);

async function request(path, input) {
  const started = performance.now();
  const response = await fetch(new URL(path, base), {
    ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}),
    headers: { authorization: `Bearer ${token}`, ...(input ? { 'content-type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const headerMs = performance.now() - started;
  const body = await response.arrayBuffer();
  const ms = performance.now() - started;
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  const result = JSON.parse(new TextDecoder().decode(body));
  if (result.code !== 0) throw new Error(`${path} returned application code ${result.code}`);
  return {
    ms,
    headerMs,
    bytes: body.byteLength,
    rows: result.data?.list?.length,
    total: result.data?.total,
    widgets: input ? Object.keys(result.data).length : undefined,
    widgetErrors: input ? Object.values(result.data).filter((widget) => widget.error).length : undefined,
  };
}

function percentile(samples, field, ratio) {
  const sorted = samples.map((row) => row[field]).sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * ratio) - 1].toFixed(2));
}

try {
  const results = [];
  for (const [name, path, input] of chosen) {
    for (let index = 0; index < 3; index++) await request(path, input);
    const samples = [];
    for (let index = 0; index < runs; index++) samples.push(await request(path, input));
    results.push({
      name,
      path,
      p50Ms: percentile(samples, 'ms', 0.5),
      p95Ms: percentile(samples, 'ms', 0.95),
      p95HeaderMs: percentile(samples, 'headerMs', 0.95),
      medianBytes: percentile(samples, 'bytes', 0.5),
      samples,
    });
  }

  const report = {
    measuredAt: new Date().toISOString(),
    revision: values.revision,
    base: base.origin,
    node: process.version,
    warmups: 3,
    runs,
    concurrency: 1,
    results,
  };
  if (values.output) await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.table(results.map(({ samples, path, ...summary }) => summary));
} finally {
  const response = await fetch(new URL('/api/auth/logout', base), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  if (!response?.ok) console.warn('The benchmark session could not be closed');
}
