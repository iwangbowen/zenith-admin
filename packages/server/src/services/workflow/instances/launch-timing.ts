import { AsyncLocalStorage } from 'node:async_hooks';
import { withDbDriverObserver, withDbQueryObserver } from '../../../db/query-metrics';

type Sample = { ms: number; sql: number; dbMs: number };
const scope = new AsyncLocalStorage<{ phase: string; started: number; samples: Map<string, Sample> }>();

export function workflowOperationPhase(phase: string): void {
  const state = scope.getStore();
  if (!state) return;
  const now = performance.now();
  state.samples.get(state.phase)!.ms += now - state.started;
  if (!state.samples.has(phase)) state.samples.set(phase, { ms: 0, sql: 0, dbMs: 0 });
  state.phase = phase;
  state.started = now;
}

/** Development-only opt-in. Query time includes driver queueing and decoding. */
export async function measureWorkflowOperation<T>(run: () => Promise<T>, statements = false, wire = false) {
  const samples = new Map<string, Sample>([['prepare', { ms: 0, sql: 0, dbMs: 0 }]]);
  const shapes = new Map<string, { calls: number; ms: number; text: number; binds: number }>();
  const transaction = new Map<string, { calls: number; ms: number }>();
  const driver = new Map<string, { calls: number; queueMs: number; firstByteMs: number; receiveMs: number }>();
  const state = { phase: 'prepare', started: performance.now(), samples };
  const execute = () => scope.run(state, () => withDbQueryObserver((elapsed, statement) => {
    const phase = samples.get(state.phase)!;
    phase.sql++;
    phase.dbMs += elapsed;
    if (!statement) return;
    const name = `sql-${state.phase}-${statement.shape}`;
    const totals = shapes.get(name) ?? { calls: 0, ms: 0, text: 0, binds: 0 };
    totals.calls++;
    totals.ms += elapsed;
    totals.text += statement.sqlBytes;
    totals.binds += statement.bindBytes;
    shapes.set(name, totals);
  }, run, statements, (part, elapsed) => {
    const totals = transaction.get(part) ?? { calls: 0, ms: 0 };
    totals.calls++;
    totals.ms += elapsed;
    transaction.set(part, totals);
  }));
  const result = wire ? await withDbDriverObserver(sample => {
    const totals = driver.get(state.phase) ?? { calls: 0, queueMs: 0, firstByteMs: 0, receiveMs: 0 };
    totals.calls++;
    totals.queueMs += sample.queueMs;
    totals.firstByteMs += sample.firstByteMs;
    totals.receiveMs += sample.receiveMs;
    driver.set(state.phase, totals);
  }, execute) : await execute();
  samples.get(state.phase)!.ms += performance.now() - state.started;
  const timing = [...samples].flatMap(([name, phase]) => [
    `wf-${name};dur=${phase.ms.toFixed(2)}`,
    `wf-${name}-db;dur=${phase.dbMs.toFixed(2)};desc="${phase.sql}"`,
  ]).concat([...shapes].sort((a, b) => b[1].ms - a[1].ms).slice(0, 24).map(([name, totals]) =>
    `${name};dur=${totals.ms.toFixed(2)};desc="${totals.calls}/${totals.text}/${totals.binds}"`,
  )).concat([...transaction].map(([part, totals]) =>
    `wf-pg-${part};dur=${totals.ms.toFixed(2)};desc="${totals.calls}"`,
  )).concat([...driver].flatMap(([phase, totals]) => [
    `wf-wire-${phase}-queue;dur=${totals.queueMs.toFixed(2)};desc="${totals.calls}"`,
    `wf-wire-${phase}-first;dur=${totals.firstByteMs.toFixed(2)}`,
    `wf-wire-${phase}-receive;dur=${totals.receiveMs.toFixed(2)}`,
  ],
  )).join(', ');
  return { result, timing };
}

export { workflowOperationPhase as workflowLaunchPhase, measureWorkflowOperation as measureWorkflowLaunch };
