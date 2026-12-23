import { Counter, Histogram, register } from 'prom-client';

type OperationLabels = 'operation' | 'status';
type SummaryStateLabels = 'source_type' | 'relation_key' | 'state';
type SummaryDurationLabels = 'source_type' | 'relation_key' | 'result';

const duration =
  (register.getSingleMetric('zenith_entity_relation_duration_seconds') as Histogram<OperationLabels> | undefined) ??
  new Histogram<OperationLabels>({
    name: 'zenith_entity_relation_duration_seconds',
    help: 'Entity relation queries',
    labelNames: ['operation', 'status'],
    buckets: [0.025, 0.1, 0.3, 1, 3],
  });
const results =
  (register.getSingleMetric('zenith_entity_relation_requests_total') as Counter<OperationLabels> | undefined) ??
  new Counter<OperationLabels>({
    name: 'zenith_entity_relation_requests_total',
    help: 'Entity relation outcomes',
    labelNames: ['operation', 'status'],
  });
const summaryStates =
  (register.getSingleMetric('zenith_entity_relation_summary_states_total') as
    | Counter<SummaryStateLabels>
    | undefined) ??
  new Counter<SummaryStateLabels>({
    name: 'zenith_entity_relation_summary_states_total',
    help: 'Qualitative entity relation summary states',
    labelNames: ['source_type', 'relation_key', 'state'],
  });
const summaryDuration =
  (register.getSingleMetric('zenith_entity_relation_summary_duration_seconds') as
    | Histogram<SummaryDurationLabels>
    | undefined) ??
  new Histogram<SummaryDurationLabels>({
    name: 'zenith_entity_relation_summary_duration_seconds',
    help: 'Relation summary latency and isolated failure reasons',
    labelNames: ['source_type', 'relation_key', 'result'],
    buckets: [0.005, 0.025, 0.1, 0.25, 0.5, 1],
  });
export function recordRelationMetric(operation: string, status: string, started: number): void {
  const labels = { operation, status };
  duration.observe(labels, (performance.now() - started) / 1000);
  results.inc(labels);
}

export function recordRelationSummaryState(sourceType: string, relationKey: string, state: string): void {
  summaryStates.inc({ source_type: sourceType, relation_key: relationKey, state });
}

export function recordRelationSummaryMetric(
  sourceType: string,
  relationKey: string,
  result: 'success' | 'timeout' | 'error' | 'budget',
  started: number,
): void {
  summaryDuration.observe(
    { source_type: sourceType, relation_key: relationKey, result },
    (performance.now() - started) / 1000,
  );
}
