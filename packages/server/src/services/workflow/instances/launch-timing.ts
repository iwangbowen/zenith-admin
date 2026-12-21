import { AsyncLocalStorage } from 'node:async_hooks';
import { withDbQueryObserver } from '../../../db/query-metrics';

type Phase = 'prepare' | 'begin' | 'instance' | 'materialize' | 'events' | 'commit' | 'response';
type Sample = { ms: number; sql: number; dbMs: number };
const scope = new AsyncLocalStorage<{ phase: Phase; started: number; samples: Map<Phase, Sample> }>();

export function workflowLaunchPhase(phase: Phase): void {
  const state = scope.getStore();
  if (!state) return;
  const now = performance.now();
  state.samples.get(state.phase)!.ms += now - state.started;
  if (!state.samples.has(phase)) state.samples.set(phase, { ms: 0, sql: 0, dbMs: 0 });
  state.phase = phase;
  state.started = now;
}

/** Development-only opt-in. Query time includes driver queueing and decoding. */
export async function measureWorkflowLaunch<T>(run: () => Promise<T>) {
  const samples = new Map<Phase, Sample>([['prepare', { ms: 0, sql: 0, dbMs: 0 }]]);
  const state = { phase: 'prepare' as Phase, started: performance.now(), samples };
  const result = await scope.run(state, () => withDbQueryObserver((elapsed) => {
    const phase = samples.get(state.phase)!;
    phase.sql++;
    phase.dbMs += elapsed;
  }, run));
  samples.get(state.phase)!.ms += performance.now() - state.started;
  const timing = [...samples].flatMap(([name, phase]) => [
    `wf-${name};dur=${phase.ms.toFixed(2)}`,
    `wf-${name}-db;dur=${phase.dbMs.toFixed(2)};desc="${phase.sql}"`,
  ]).join(', ');
  return { result, timing };
}
