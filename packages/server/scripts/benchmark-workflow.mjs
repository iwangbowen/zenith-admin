import { appendFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../../..');
const requireServer = createRequire(resolve(root, 'packages/server/package.json'));
const postgresModule = requireServer('postgres');
const postgres = postgresModule.default ?? postgresModule;
const base = process.env.WB_URL ?? 'http://localhost:5373';
const url = new URL(base);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('Use a local development URL');
if (!process.env.WB_PASSWORD) throw Error('Set WB_PASSWORD to a local development account password');
process.loadEnvFile(resolve(root, 'packages/server/.env'));
const dbUrl = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname)) throw Error('Use a local development database');
const db = postgres(dbUrl.toString(), {
  max: 1,
  connect_timeout: 5,
  onnotice: () => {},
  connection: { default_transaction_read_only: 'on', application_name: 'zenith_workflow_benchmark' },
});
const apiPid = Number(process.env.WB_API_PID ?? 0);
const requestTimeoutMs = Number(process.env.WB_TIMEOUT_MS ?? 45000);
const timingMode = process.env.WB_TIMING;
const formBytes = Number(process.env.WB_FORM_BYTES ?? 0);
const inflightLimit = Number(process.env.WB_INFLIGHT_LIMIT ?? 200);
const drainSeconds = Number(process.env.WB_DRAIN_SECONDS ?? 0);
if (!Number.isSafeInteger(drainSeconds) || drainSeconds < 0 || drainSeconds > 600)
  throw Error('WB_DRAIN_SECONDS must be between 0 and 600');
if (!Number.isSafeInteger(formBytes) || formBytes < 0 || formBytes > 65536)
  throw Error('WB_FORM_BYTES must be between 0 and 65536');
if (!Number.isSafeInteger(inflightLimit) || inflightLimit < 1 || inflightLimit > 2000)
  throw Error('WB_INFLIGHT_LIMIT must be between 1 and 2000');
const sampleForm = formBytes ? { amount: 123, description: 'a'.repeat(formBytes) } : { amount: 123 };
const mode = process.argv[2] ?? 'full';
const splitMode = mode === 'capacity' || mode === 'rate' || mode === 'delay';
const apiOnly = process.env.WB_API_ONLY === '1';
const lockDiagnostics = process.env.WB_LOCK_DIAGNOSTICS === '1';
const sourceRef = process.env.WB_SOURCE_REF;
const settleSeconds = Number(process.env.WB_SETTLE_SECONDS ?? 0);
if (!['full', 'smoke', 'numbering', 'contention', 'capacity', 'rate', 'delay'].includes(mode))
  throw Error('Unknown benchmark mode');
if (apiOnly && mode !== 'rate') throw Error('WB_API_ONLY requires rate mode');
if (sourceRef && !/^[0-9a-f]{7,40}$/.test(sourceRef)) throw Error('WB_SOURCE_REF must be a commit hash');
if (!Number.isSafeInteger(settleSeconds) || settleSeconds < 0 || settleSeconds > 120)
  throw Error('WB_SETTLE_SECONDS must be between 0 and 120');
const urls = (process.env.WB_API_URLS ?? base).split(',').map((address) => new URL(address));
const metricUrls = (process.env.WB_METRICS_URLS ?? '')
  .split(',')
  .filter(Boolean)
  .map((address) => new URL(address));
if ([...urls, ...metricUrls].some((address) => !['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)))
  throw Error('Use only local endpoints');
const runId =
  'WF-BENCH-' +
  new Date()
    .toISOString()
    .replaceAll(/[-:.TZ]/g, '')
    .slice(0, 17);
const resultDirectory = resolve(root, 'output/workflow-benchmark', runId);
mkdirSync(resultDirectory, { recursive: true });
const raw = resolve(resultDirectory, 'results.jsonl');
let token;
const api = '/api/workflows';
let hasCheckpointerStats = false;

function healthyForBenchmark(health) {
  return (
    (health.status === 'ok' || (apiOnly && health.status === 'degraded')) &&
    Object.entries(health.checks).every(
      ([name, status]) => status === 'ok' || (apiOnly && name === 'workers' && status === 'degraded'),
    )
  );
}

function emit(type, data, brief = data) {
  appendFileSync(raw, JSON.stringify({ type, ...data }) + '\n');
  console.log(type, JSON.stringify(brief));
}

async function request(
  method,
  path,
  input,
  idempotencyKey,
  target = base,
  timing = timingMode === '1' ? '1' : undefined,
) {
  const start = performance.now();
  const headers = {};
  if (input !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  if (timing && method === 'POST' && path === api + '/instances') headers['X-Workflow-Timing'] = timing;
  const response = await fetch(target + path, {
    method,
    headers,
    body: input === undefined ? undefined : JSON.stringify(input),
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  const content = await response.text();
  const ms = performance.now() - start;
  let envelope;
  try {
    envelope = JSON.parse(content);
  } catch {
    /* Keep the HTTP status for a non-JSON response. */
  }
  if (!response.ok || envelope?.code !== 0) {
    throw Object.assign(Error(envelope?.message ?? 'Unexpected response body'), {
      httpStatus: response.status,
      path,
      code: envelope?.code,
      ms,
    });
  }
  return {
    data: envelope.data,
    ms,
    responseBytes: Buffer.byteLength(content),
    timing: response.headers.get('server-timing'),
  };
}

function quantiles(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const value = (p) => (sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2) : null);
  return { n: sorted.length, p50: value(0.5), p95: value(0.95), p99: value(0.99), max: value(1) };
}

function groupCounts(values) {
  return Object.fromEntries(
    [...new Set(values)].map((value) => [value, values.filter((other) => other === value).length]),
  );
}

function workflowGraph(kind) {
  const node = (key, type, extra = {}) => ({
    id: key,
    type: 'workflowNode',
    position: { x: 0, y: 0 },
    data: { key, type, label: key, ...extra },
  });
  const reviewer = (key, approvalType) =>
    node(key, 'approve', {
      approvalType,
      approveMethod: 'or',
      assigneeType: 'initiator',
      sameInitiatorStrategy: 'selfApprove',
      emptyStrategy: 'reject',
      signaturePolicy: 'none',
    });
  const begin = node('start', 'start');
  const end = node('end', 'end');
  const single = (step) => ({
    nodes: [begin, step, end],
    links: [
      ['start', step.id],
      [step.id, 'end'],
    ],
  });
  const graphs = {
    auto: single(reviewer('approve', 'autoApprove')),
    manual: single(reviewer('approve', 'manual')),
    parallel: {
      nodes: [
        begin,
        node('fork', 'parallelGateway'),
        reviewer('a', 'manual'),
        reviewer('b', 'manual'),
        node('join', 'parallelGateway'),
        end,
      ],
      links: [
        ['start', 'fork'],
        ['fork', 'a'],
        ['fork', 'b'],
        ['a', 'join'],
        ['b', 'join'],
        ['join', 'end'],
      ],
    },
    delay: {
      nodes: [
        begin,
        node('delay', 'delay', { delayType: 'toDate', targetDate: 'wakeAt' }),
        reviewer('approve', 'autoApprove'),
        end,
      ],
      links: [
        ['start', 'delay'],
        ['delay', 'approve'],
        ['approve', 'end'],
      ],
    },
  };
  const { nodes, links } = graphs[kind];
  return {
    nodes,
    edges: links.map(([source, target]) => ({ id: source + '-' + target, source, target })),
    settings: { allowWithdraw: false, allowResubmit: false, notifyInitiator: false, approverDedupMode: 'none' },
  };
}

async function setUp(
  userId,
  graphs = Object.fromEntries(['auto', 'manual', 'parallel', 'delay'].map((kind) => [kind, kind])),
) {
  const { data: form } = await request('POST', api + '/forms', {
    name: runId,
    schema: {
      fields: [
        { key: 'amount', label: 'Amount', type: 'number' },
        { key: 'wakeAt', label: 'Wake at (ISO 8601)', type: 'text' },
        ...(formBytes ? [{ key: 'description', label: 'Description', type: 'textarea' }] : []),
      ],
    },
  });
  emit('form', { id: form.id, name: form.name });
  const fixtures = {};
  for (const [kind, graph] of Object.entries(graphs)) {
    const { data: draft } = await request('POST', api + '/definitions', {
      name: runId + '-' + kind,
      formId: form.id,
      flowData: workflowGraph(graph),
      initiatorScopeType: 'users',
      initiatorScopeIds: [userId],
    });
    emit('draft', { kind, id: draft.id, name: draft.name });
    const { data: definition } = await request('POST', api + '/definitions/' + draft.id + '/publish');
    fixtures[kind] = definition.id;
    emit('definition', { kind, id: definition.id, name: definition.name, version: definition.version });
  }
  return fixtures;
}

function assert(condition, message) {
  if (!condition) throw Error(message);
}

async function journey(kind, id, title, wakeAt, target = base, timing) {
  const start = performance.now();
  const row = { title, approvalsMs: [] };
  try {
    const created = await request(
      'POST',
      api + '/instances',
      {
        definitionId: id,
        title,
        formData: wakeAt ? { ...sampleForm, wakeAt } : sampleForm,
      },
      undefined,
      target,
      timing,
    );
    const instance = created.data;
    row.createMs = created.ms;
    row.createBytes = created.responseBytes;
    if (created.timing) row.timing = created.timing;
    row.instanceId = instance.id;
    row.initialStatus = instance.status;
    if (kind === 'manual' || kind === 'parallel') {
      const expected = kind === 'manual' ? ['approve'] : ['a', 'b'];
      const detail = await request('GET', api + '/instances/' + instance.id);
      row.detailMs = detail.ms;
      const pending = (detail.data.tasks ?? [])
        .filter((task) => task.status === 'pending')
        .sort((a, b) => a.nodeKey.localeCompare(b.nodeKey));
      assert(
        JSON.stringify(pending.map((task) => task.nodeKey)) === JSON.stringify(expected),
        'Unexpected pending tasks: ' +
          JSON.stringify((detail.data.tasks ?? []).map(({ nodeKey, status }) => ({ nodeKey, status }))),
      );
      // Keep one request in flight per client. The first parallel approval must leave its sibling waiting.
      for (const [index, task] of pending.entries()) {
        const approved = await request('POST', api + '/tasks/' + task.id + '/approve', {});
        row.approvalsMs.push(approved.ms);
        const status = index === pending.length - 1 ? 'approved' : 'running';
        assert(
          approved.data.id === instance.id && approved.data.status === status,
          'Unexpected instance state after approval: ' + approved.data.status,
        );
      }
    } else {
      assert(
        instance.status === (kind === 'delay' ? 'running' : 'approved'),
        'Unexpected initial status: ' + instance.status,
      );
    }
  } catch (error) {
    row.error = {
      message: error.message,
      httpStatus: error.httpStatus,
      code: error.code,
      path: error.path,
      ms: error.ms,
    };
  }
  row.totalMs = +(performance.now() - start).toFixed(3);
  return row;
}

async function verify(definitionId, prefix, expectedTasks, rows) {
  const definitionIds = [definitionId].flat();
  const persisted = await db`
    select i.id, i.title, i.status, i.created_at, i.completed_at, i.definition_id, i.serial_no,
      array(select t.node_key from workflow_tasks t where t.instance_id=i.id
        and t.status='approved' and t.node_key = any(${expectedTasks}::text[]) order by t.node_key) approved_nodes,
      (select count(*)::int from workflow_tokens t where t.instance_id=i.id and t.status='active') active_tokens,
      (select count(*)::int from workflow_tasks t where t.instance_id=i.id and t.status in ('pending','waiting')) open_tasks
    from workflow_instances i where i.definition_id=any(${definitionIds}::int[]) and i.title like ${prefix + '%'}
    order by i.id`;
  const byTitle = new Map(persisted.map((row) => [row.title, row]));
  const valid = (row) =>
    row?.status === 'approved' &&
    row.completed_at &&
    row.active_tokens === 0 &&
    row.open_tasks === 0 &&
    JSON.stringify(row.approved_nodes) === JSON.stringify(expectedTasks);
  const mismatch = rows.filter(
    (row) => !row.error && (!valid(byTitle.get(row.title)) || byTitle.get(row.title)?.id !== row.instanceId),
  );
  return {
    count: persisted.length,
    statuses: groupCounts(persisted.map((row) => row.status)),
    invalid: persisted.filter((row) => !valid(row)).map((row) => row.id),
    mismatch: mismatch.map((row) => row.title),
    persisted,
  };
}

async function collectActivity(samples) {
  const [row] = await db`
    with activity as (
      select pid, application_name, xact_start, state, wait_event_type, wait_event,
        coalesce(substring(query from 'pg_advisory_[a-z_]+'),
                 substring(query from '(?:workflow|domain_event|numbering|notification)[a-z_]+'), 'other') relation
      from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'
    ) select clock_timestamp() ts,
      count(*) filter (where state='active')::int active,
      count(*) filter (where state='active' and wait_event_type='Lock')::int locks,
      count(*) filter (where state='active' and wait_event_type='IO')::int io,
      count(*) filter (where state='active' and wait_event_type='LWLock')::int lwlocks,
      count(*) filter (where state='idle in transaction')::int idle_tx,
      coalesce(jsonb_agg(jsonb_build_array(wait_event, relation))
        filter (where state='active' and wait_event_type='Lock'), '[]'::jsonb) lock_events,
      ${
        lockDiagnostics
          ? db`coalesce(jsonb_agg(jsonb_build_object(
        'waiter', pid, 'application', application_name, 'event', wait_event, 'relation', relation,
        'blockers', (select jsonb_agg(jsonb_build_object('pid', b.pid, 'application', b.application_name,
          'state', b.state, 'relation', b.relation, 'xact_ms', extract(epoch from (clock_timestamp() - b.xact_start))*1000))
          from activity b where b.pid=any(pg_blocking_pids(a.pid)))))
          filter (where state='active' and wait_event_type='Lock'), '[]'::jsonb)`
          : db`'[]'::jsonb`
      } blockers
    from activity a`;
  samples.push(row);
}

async function sampleCheckpointer() {
  const [sample] = await db`select clock_timestamp() ts, c.num_timed, c.num_requested,
    c.write_time, c.sync_time, c.buffers_written, pg_current_wal_lsn() wal_lsn
    from pg_stat_checkpointer c`;
  return sample;
}

function apiProcess() {
  if (!apiPid) return null;
  const data = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Get-Process -Id ' + apiPid + ' | Select-Object CPU,WorkingSet64 | ConvertTo-Json -Compress',
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  return JSON.parse(data);
}

async function measure(kind, definitionId, concurrency, tag, options = {}) {
  const definitionIds = [definitionId].flat();
  const prefix = runId + '-' + kind + '-' + tag + '-';
  const durationMs = options.durationMs ?? 10000;
  const limit = options.limit ?? 1500;
  const rows = [];
  const activity = [];
  let activityError;
  const before = options.sample ? apiProcess() : null;
  let sampling = false;
  let latestSample = Promise.resolve();
  const timer = options.sample
    ? setInterval(() => {
        if (sampling) return;
        sampling = true;
        latestSample = collectActivity(activity)
          .catch((err) => {
            activityError = err.message;
          })
          .finally(() => {
            sampling = false;
          });
      }, 350)
    : null;
  let next = 0;
  let consecutiveErrors = 0;
  let stop = false;
  const start = performance.now();
  async function client(index) {
    const fixture = definitionIds[index % definitionIds.length];
    while (!stop && next < limit && performance.now() - start < durationMs) {
      const title = prefix + ++next;
      const row = await journey(
        kind,
        fixture,
        title,
        options.wakeAt,
        options.distribute ? urls[index % urls.length].origin : base,
      );
      rows.push(row);
      consecutiveErrors = row.error ? consecutiveErrors + 1 : 0;
      if (row.error?.httpStatus === 429 || consecutiveErrors >= 5) stop = true;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, index) => client(index)));
  const elapsedMs = performance.now() - start;
  if (timer) clearInterval(timer);
  await latestSample;
  const after = options.sample ? apiProcess() : null;
  const success = rows.filter((row) => !row.error);
  const summary = {
    kind,
    tag,
    concurrency,
    started: rows.length,
    success: success.length,
    elapsedMs: +elapsedMs.toFixed(2),
    throughput: +(success.length / (elapsedMs / 1000)).toFixed(2),
    stoppedEarly: stop,
    total: quantiles(success.map((row) => row.totalMs)),
    create: quantiles(success.map((row) => row.createMs)),
    detail: quantiles(success.flatMap((row) => (row.detailMs === undefined ? [] : [row.detailMs]))),
    approve: quantiles(success.flatMap((row) => row.approvalsMs)),
    journeysOver10s: success.filter((row) => row.totalMs > 10000).length,
    httpOver10s: success.flatMap((row) => [row.createMs, row.detailMs, ...row.approvalsMs]).filter((ms) => ms > 10000)
      .length,
    errors: groupCounts(rows.filter((row) => row.error).map((row) => row.error.httpStatus ?? row.error.message)),
    ...(before && after
      ? {
          apiCpuCorePct: +(((after.CPU - before.CPU) / (elapsedMs / 1000)) * 100).toFixed(1),
          apiRssMiB: +(after.WorkingSet64 / 1024 ** 2).toFixed(1),
        }
      : {}),
    dbActivity: {
      samples: activity.length,
      activeMax: Math.max(0, ...activity.map((x) => x.active)),
      lockSampleCount: activity.filter((x) => x.locks > 0).length,
      locksMax: Math.max(0, ...activity.map((x) => x.locks)),
      ioMax: Math.max(0, ...activity.map((x) => x.io)),
      lockEvents: groupCounts(activity.flatMap((x) => x.lock_events.map((event) => event.join('/')))),
      activityError,
    },
  };
  emit('batch', { ...summary, prefix, definitionId, rows, activity }, summary);
  if (kind !== 'delay') {
    const taskKeys = kind === 'parallel' ? ['a', 'b'] : ['approve'];
    const verification = await verify(definitionId, prefix, taskKeys, rows);
    const { persisted, ...brief } = verification;
    emit('verify', { kind, tag, definitionId, ...brief, persisted }, { kind, tag, ...brief });
    const consistent =
      !verification.mismatch.length &&
      !verification.invalid.length &&
      verification.count >= success.length &&
      verification.count <= rows.length &&
      new Set(persisted.map((row) => row.title)).size === persisted.length &&
      persisted.every((row) => row.serial_no) &&
      new Set(persisted.map((row) => row.definition_id + ':' + row.serial_no)).size === persisted.length;
    if (options.sample) {
      if (!consistent) emit('verify-alert', { kind, tag, message: 'Unexpected persisted workflows' });
    } else {
      assert(
        consistent && verification.count === success.length && success.length === rows.length,
        'Persisted workflow verification failed for ' + kind + '/' + tag,
      );
    }
  }
  assert(!stop, 'Stopped after repeated errors or rate limiting');
  return { rows, prefix, summary };
}

async function contentionComparison(userId) {
  const fixtures = await setUp(userId, { a: 'auto', b: 'auto', c: 'auto', d: 'auto' });
  const definitions = Object.values(fixtures);
  const numbering = await db`
    select d.id, v.rule_id, v.id version_id, v.config->>'scope' scope
    from workflow_definitions d join numbering_versions v on v.id=(d.flow_data #>> '{settings,numbering,versionId}')::int
    where d.id=any(${definitions}::int[]) order by d.id`;
  assert(
    numbering.length === definitions.length &&
      numbering.every((row) => row.scope === 'owner') &&
      new Set(numbering.map((row) => row.version_id)).size === 1,
    'Definitions must use the same per-owner numbering rule',
  );
  emit('numbering', { definitions, numbering });
  await measure('auto', definitions, 8, 'warm', { limit: 32 });
  for (const [id, tag] of [
    [fixtures.a, 'single-r1'],
    [definitions, 'four-r1'],
    [definitions, 'four-r2'],
    [fixtures.a, 'single-r2'],
  ]) {
    await measure('auto', id, 16, tag, { durationMs: 14000, sample: true });
    await sleep(1400);
  }
  const counters = await db`
    select c.rule_id, c.scope_key, c.period_key, c.value::text
    from numbering_counters c where c.rule_id=${numbering[0].rule_id}
      and split_part(c.scope_key, '/owner:', 2)=any(${definitions.map(String)}::text[]) order by c.scope_key`;
  emit('numbering-counters', { counters });
  assert(counters.length >= definitions.length, 'Expected separate counters by workflow definition');
}

async function delayBurst(definitionId, limit, tag) {
  const wakeAt = new Date(Date.now() + (limit <= 3 ? 4500 : limit <= 32 ? 25000 : 75000)).toISOString();
  const submitConcurrency = splitMode ? 32 : 16;
  const { rows, prefix, summary } = await measure('delay', definitionId, Math.min(limit, submitConcurrency), tag, {
    limit,
    durationMs: 65000,
    wakeAt,
    distribute: splitMode,
  });
  const readLedger = () => db`
    select i.id, i.status instance_status, i.completed_at, i.created_at, j.id job_id, j.run_at,
      j.created_at enqueued_at, j.status job_status, j.attempts, e.status attempt_status,
      e.scheduled_at, e.started_at, e.finished_at, e.duration_ms
    from workflow_instances i left join workflow_jobs j on j.instance_id=i.id and j.job_type='delay_wake'
    left join workflow_job_executions e on e.job_id=j.id
    where i.definition_id=${definitionId} and i.title like ${prefix + '%'} order by i.id, e.attempt`;
  let ledger = [];
  const deadline = Date.parse(wakeAt) + 90000;
  do {
    ledger = await readLedger();
    if (
      ledger.length >= rows.length &&
      ledger.every((row) => row.instance_status === 'approved' && row.job_status === 'succeeded' && row.finished_at)
    )
      break;
    if (ledger.some((row) => row.job_status === 'dead')) break;
    await sleep(500);
  } while (Date.now() < deadline);
  const distinct = new Set(ledger.map((row) => row.id));
  const good = ledger.filter(
    (row) =>
      row.instance_status === 'approved' &&
      row.job_status === 'succeeded' &&
      row.attempts === 1 &&
      row.attempt_status === 'succeeded' &&
      +row.scheduled_at === Date.parse(wakeAt) &&
      +row.enqueued_at < Date.parse(wakeAt) &&
      +row.started_at >= +row.scheduled_at &&
      row.finished_at,
  );
  const verification = await verify(definitionId, prefix, ['approve'], rows);
  const finished = good.map((row) => +row.finished_at - +row.scheduled_at);
  const drainedMs = finished.length ? Math.max(...finished) : null;
  const counts = {
    tag,
    requested: limit,
    accepted: summary.success,
    ledger: ledger.length,
    unique: distinct.size,
    completed: good.length,
    instanceStatuses: groupCounts(ledger.map((row) => row.instance_status)),
    jobStatuses: groupCounts(ledger.map((row) => row.job_status)),
    attemptStatuses: groupCounts(ledger.map((row) => row.attempt_status)),
    queueMs: quantiles(good.map((row) => +row.started_at - +row.scheduled_at)),
    executionMs: quantiles(good.map((row) => row.duration_ms)),
    dueToJobFinishMs: quantiles(finished),
    launchToInstanceFinishMs: quantiles(good.map((row) => +row.completed_at - +row.created_at)),
    drainedMs,
    throughput: drainedMs ? +(good.length / (drainedMs / 1000)).toFixed(2) : null,
    invalidInstances: verification.invalid,
    mismatch: verification.mismatch,
  };
  emit('delay', { ...counts, wakeAt, ledger }, counts);
  assert(
    good.length === limit &&
      distinct.size === limit &&
      ledger.length === limit &&
      !verification.invalid.length &&
      !verification.mismatch.length,
    'Delay ledger verification failed for ' + tag,
  );
}

async function workflowOutboxSample(definitionId) {
  const rows = await db`select d.consumer_key,
    count(*)::int total,
    count(*) filter (where d.status in ('succeeded','skipped'))::int done,
    count(*) filter (where d.status='skipped')::int skipped,
    count(*) filter (where d.status='dead')::int dead,
      count(*) filter (where d.status='running')::int running,
      count(*) filter (where d.status='running' and d.lease_until <= statement_timestamp())::int expired,
    extract(epoch from clock_timestamp() - min(e.occurred_at)
      filter (where d.status in ('pending','retrying','running')))::float8 oldest_seconds
    from event_consumer_deliveries d join event_outbox e on e.id=d.event_id
    where e.domain='workflow' and e.ordering_key in (
      select 'workflow:'||id::text from workflow_instances where definition_id=${definitionId}
    ) group by d.consumer_key order by d.consumer_key`;
  return {
    at: Date.now(),
    rows,
    count: rows.reduce((n, row) => n + row.total - row.done - row.dead, 0),
    dead: rows.reduce((n, row) => n + row.dead, 0),
  };
}

async function observeOutboxDrain(definitionId, started) {
  const deadline = Date.now() + drainSeconds * 1000;
  const samples = [];
  do {
    const sample = await workflowOutboxSample(definitionId);
    samples.push(sample);
    if (!sample.count || Date.now() >= deadline) break;
    await sleep(Math.min(2000, Math.max(0, deadline - Date.now())));
  } while (true);
  const last = samples.at(-1);
  emit(
    'outbox-drain',
    { samples, count: last.count, dead: last.dead, elapsedMs: last.at - started, consumers: last.rows },
    { count: last.count, dead: last.dead, elapsedMs: last.at - started },
  );
}

function arrivalWindows(rows, good, seconds) {
  const bucketMs = 10_000;
  const windows = Array.from({ length: Math.ceil((seconds * 1000) / bucketMs) }, (_, index) => ({
    endSeconds: Math.min(seconds, (index + 1) * 10),
    issued: 0,
    settled: 0,
    completed: 0,
    latency: [],
  }));
  for (const row of rows) {
    const issued = windows[Math.floor(row.scheduledMs / bucketMs)];
    issued.issued++;
    const settled =
      row.wallCompleteMs < seconds * 1000 ? windows[Math.floor(row.wallCompleteMs / bucketMs)] : undefined;
    if (settled) settled.settled++;
    if (!row.error) {
      if (settled) settled.completed++;
      issued.latency.push(row.wallCompleteMs - row.scheduledMs);
    }
  }
  let outstanding = 0;
  const buckets = windows.map(({ latency, ...window }) => {
    outstanding += window.issued - window.settled;
    return { ...window, outstanding, p95: quantiles(latency).p95 };
  });
  const steadyFrom = Math.min(30, Math.floor(seconds / 3));
  const steady = good.filter((row) => row.wallCompleteMs >= steadyFrom * 1000 && row.wallCompleteMs < seconds * 1000);
  return { steadyFrom, steadyCompletionsPerSecond: +(steady.length / (seconds - steadyFrom)).toFixed(2), buckets };
}

async function fixedArrival(definitionId, arrivalsPerSecond, seconds, tag) {
  const prefix = runId + '-auto-' + tag + '-';
  const count = arrivalsPerSecond * seconds;
  const rows = [];
  const inflight = new Set();
  const assigned = Object.fromEntries(urls.map((target) => [target.origin, 0]));
  const samples = [];
  const telemetry = [];
  const outbox = [];
  const checkpoints = [];
  let monitorBusy = false;
  let sampleError;
  const timer = setInterval(async () => {
    if (monitorBusy) return;
    monitorBusy = true;
    try {
      await collectActivity(samples);
      if (samples.length % 5 === 1) outbox.push(await workflowOutboxSample(definitionId));
      if (hasCheckpointerStats && samples.length % 10 === 1) checkpoints.push(await sampleCheckpointer());
      if (metricUrls.length && samples.length % 10 === 1) {
        const readings = await Promise.allSettled(
          metricUrls.map(async (url) => {
            const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
            if (!response.ok) return { url: url.href, status: response.status };
            const lines = (await response.text())
              .split('\n')
              .filter((row) =>
                /^(process_cpu_seconds_total|process_resident_memory_bytes|zenith_event_loop_lag_p99_ms|zenith_db_connections)/.test(
                  row,
                ),
              );
            return { url: url.href, lines };
          }),
        );
        telemetry.push({
          at: Date.now(),
          readings: readings.map((result, index) =>
            result.status === 'fulfilled'
              ? result.value
              : { url: metricUrls[index].href, error: result.reason?.message ?? 'Metrics unavailable' },
          ),
        });
      }
    } catch (error) {
      sampleError = error.message;
    } finally {
      monitorBusy = false;
    }
  }, 1000);
  let dropped = 0;
  let peak = 0;
  const start = performance.now();
  try {
    for (let i = 0; i < count; i++) {
      const at = start + (i * 1000) / arrivalsPerSecond;
      const wait = at - performance.now();
      if (wait > 1) await sleep(wait);
      if (inflight.size >= inflightLimit || performance.now() - at > 1000) {
        dropped++;
        continue;
      }
      const target = urls[i % urls.length].origin;
      const title = prefix + i;
      assigned[target]++;
      const timing = timingMode === '2' && i % 31 === 0 ? '2' : undefined;
      const dispatchLagMs = +Math.max(0, performance.now() - at).toFixed(3);
      const promise = journey('auto', definitionId, title, undefined, target, timing)
        .then((row) => {
          rows.push({
            ...row,
            target,
            scheduledMs: +(at - start).toFixed(3),
            dispatchLagMs,
            wallCompleteMs: +(performance.now() - start).toFixed(3),
          });
        })
        .finally(() => inflight.delete(promise));
      inflight.add(promise);
      peak = Math.max(peak, inflight.size);
    }
    await Promise.all(inflight);
  } finally {
    clearInterval(timer);
  }
  const elapsedMs = performance.now() - start;
  const arrivalStopped = Date.now() - Math.max(0, elapsedMs - seconds * 1000);
  const good = rows.filter((row) => !row.error);
  const summary = {
    tag,
    arrivalsPerSecond,
    seconds,
    count,
    dropped,
    assigned,
    peak,
    received: rows.length,
    success: good.length,
    withinWindow: good.filter((row) => row.wallCompleteMs <= seconds * 1000).length,
    throughput: +((1000 * good.length) / elapsedMs).toFixed(2),
    latencyMs: quantiles(good.map((row) => row.wallCompleteMs - row.scheduledMs)),
    dispatchLagMs: quantiles(rows.map((row) => row.dispatchLagMs)),
    errors: groupCounts(rows.filter((row) => row.error).map((row) => row.error.httpStatus ?? row.error.message)),
    peakLocks: Math.max(0, ...samples.map((row) => row.locks)),
    sampleError,
    ...arrivalWindows(rows, good, seconds),
  };
  const { buckets, ...brief } = summary;
  emit('arrival', { ...brief, buckets, definitionId, prefix, rows, samples, telemetry, outbox, checkpoints }, brief);
  const { persisted, ...verified } = await verify(definitionId, prefix, ['approve'], rows);
  const serialCount = new Set(persisted.map((row) => row.serial_no)).size;
  emit('arrival-verify', { tag, ...verified, serialCount });
  assert(
    !verified.mismatch.length &&
      !verified.invalid.length &&
      verified.count === serialCount &&
      persisted.every((row) => row.serial_no),
    'Capacity data failed persistence verification',
  );
  if (!apiOnly) await observeOutboxDrain(definitionId, arrivalStopped);
}

async function replayLaunch(definitionId) {
  const prefix = runId + '-auto-replay-';
  const input = { definitionId, title: prefix + '1', formData: sampleForm };
  const replays = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      request('POST', api + '/instances', input, prefix, urls[index % urls.length].origin),
    ),
  );
  assert(new Set(replays.map((r) => r.data.id)).size === 1, 'Concurrent retry created more than one instance');
  assert(
    new Set(replays.map((r) => r.data.serialNo)).size === 1 && replays[0].data.serialNo,
    'Retry changed the serial number',
  );
  try {
    await request('POST', api + '/instances', { ...input, title: prefix + 'conflict' }, prefix);
    throw Error('Reused with different payload');
  } catch (error) {
    assert(error.httpStatus === 409, 'Mismatched payload must return 409');
  }
  const id = replays[0].data.id;
  const verified = await verify(definitionId, prefix, ['approve'], [{ title: input.title, instanceId: id }]);
  assert(
    verified.count === 1 && !verified.mismatch.length && !verified.invalid.length,
    'Replay persistence verification failed',
  );
  emit('idempotency', { replayed: replays.length, instanceId: id, title: input.title, definitionId });
}

try {
  const { data: health } = await request('GET', '/api/health');
  assert(
    healthyForBenchmark(health) && health.roles.includes('api') && (splitMode || health.roles.includes('worker')),
    'API/Worker health precheck failed',
  );
  const [database] = await db`
    select current_database() name, current_setting('server_version') version,
      current_setting('default_transaction_read_only') read_only,
      exists(select 1 from pg_extension where extname='pg_stat_statements') statement_stats,
      to_regclass('pg_catalog.pg_stat_checkpointer') is not null as checkpointer_stats`;
  hasCheckpointerStats = lockDiagnostics && database.checkpointer_stats;
  const { data: login } = await request('POST', '/api/auth/login', {
    username: process.env.WB_USERNAME ?? 'admin',
    password: process.env.WB_PASSWORD,
    deviceId: 'zenith-workflow-benchmark',
  });
  token = login.token?.accessToken;
  assert(token && login.user?.id, 'Login requires an authenticated development session');
  const { data: runtime } = await request('GET', api + '/engine/jobs/runtime-status');
  emit('run', {
    runId,
    mode,
    base,
    health,
    runtime,
    database,
    apiPid,
    requestTimeoutMs,
    formBytes,
    inflightLimit,
    node: process.version,
    apiUrls: urls.map((address) => address.origin),
    apiOnly,
    lockDiagnostics,
    sourceRef,
    settleSeconds,
    checkout: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  });
  if (splitMode) {
    assert(
      urls.length === 2 && new Set(urls.map((address) => address.origin)).size === 2,
      'Expected two distinct APIs',
    );
    assert(
      apiOnly ? runtime.activeWorkers === 0 : runtime.activeWorkers === 2 && runtime.totalSlots >= 32,
      apiOnly ? 'API-only diagnosis requires no active workers' : 'Expected two workers',
    );
    for (const target of urls) {
      const { data: probe } = await request('GET', '/api/health', undefined, undefined, target.origin);
      assert(
        healthyForBenchmark(probe) && probe.roles.join(',') === 'api',
        'Capacity targets must be independent API processes',
      );
    }
    const graphs = { auto: 'auto', delay: 'delay' };
    if (mode === 'rate') delete graphs.delay;
    if (mode === 'delay') delete graphs.auto;
    const fixtures = await setUp(login.user.id, graphs);
    if (fixtures.auto) {
      await measure('auto', fixtures.auto, 8, 'warm', { limit: 32, distribute: true });
      await replayLaunch(fixtures.auto);
      if (settleSeconds) await sleep(settleSeconds * 1000);
      const seconds = Number(process.env.WB_ARRIVAL_SECONDS ?? (mode === 'capacity' ? 300 : 30));
      const rate = mode === 'capacity' ? 50 : Number(process.env.WB_ARRIVAL_RATE ?? 12);
      assert(Number.isSafeInteger(seconds) && seconds > 0, 'WB_ARRIVAL_SECONDS must be a positive integer');
      assert(Number.isSafeInteger(rate) && rate > 0, 'WB_ARRIVAL_RATE must be a positive integer');
      await fixedArrival(fixtures.auto, rate, seconds, mode);
    }
    if (fixtures.delay) {
      if (mode === 'capacity') await delayBurst(fixtures.delay, 128, 'size128-capacity');
      await delayBurst(fixtures.delay, 1000, 'size1000-capacity');
    }
  } else if (mode === 'numbering') {
    const fixtures = await setUp(login.user.id, { auto: 'auto' });
    const batch = await measure('auto', fixtures.auto, 16, 'ranges', { limit: 145, durationMs: 90000, sample: true });
    assert(batch.summary.success === 145, 'Expected a batch that spans three number blocks');
    await replayLaunch(fixtures.auto);
    const [counts] = await db`select count(*)::int instances, count(distinct i.serial_no)::int serials,
      (select count(*)::int from numbering_allocations a where a.scene='workflow.instance' and a.owner_key=${String(fixtures.auto)}) allocations,
      (select value::text from numbering_counters c where scope_key=${'tenant:0/owner:' + fixtures.auto}) high
      from workflow_instances i where definition_id=${fixtures.auto}`;
    assert(
      counts.instances === 146 &&
        counts.serials === 146 &&
        counts.allocations === 146 &&
        Number(counts.high) % 64 === 0,
      'Unexpected persisted workflow count or numbering watermark',
    );
    emit('numbering', { counts });
  } else if (mode === 'contention') {
    await contentionComparison(login.user.id);
  } else {
    const fixtures = await setUp(login.user.id);
    for (const kind of ['auto', 'manual', 'parallel']) {
      await measure(kind, fixtures[kind], 1, 'smoke', { limit: 2 });
    }
    await delayBurst(fixtures.delay, 2, 'smoke');
    if (mode === 'full') {
      for (const kind of ['auto', 'manual', 'parallel']) {
        await measure(kind, fixtures[kind], 4, 'warm', { limit: 32 });
        for (const [repeat, levels] of [
          [1, [1, 4, 8, 16, 32]],
          [2, [32, 16, 8, 4, 1]],
        ]) {
          for (const concurrency of levels) {
            await measure(kind, fixtures[kind], concurrency, 'c' + concurrency + 'r' + repeat, { sample: true });
            await sleep(1200);
          }
        }
      }
      for (const [limit, tag] of [
        [32, 'size32r1'],
        [128, 'size128r1'],
        [128, 'size128r2'],
      ]) {
        await delayBurst(fixtures.delay, limit, tag);
      }
    }
  }
  const { data: afterHealth } = await request('GET', '/api/health');
  const { data: afterRuntime } = await request('GET', api + '/engine/jobs/runtime-status');
  emit('finish', { health: afterHealth, runtime: afterRuntime });
  console.log('Results:', raw);
} catch (error) {
  emit('fatal', { message: error.message, httpStatus: error.httpStatus, code: error.code, path: error.path });
  process.exitCode = 1;
} finally {
  await db.end({ timeout: 5 });
}
