import { onInvalidate } from '../../../lib/invalidation-bus';
import { validateFlowData } from '../../../lib/workflow-engine';
import type { WorkflowDefinitionRow } from '../../../db/schema';
import type { WorkflowFlowData } from '@zenith/shared/workflow';

const validated = new Map<number, string>();
onInvalidate('workflow_definitions', () => validated.clear());

/** A row revision remains authoritative even if an invalidation notification was missed. */
export function validateLaunchDefinition(definition: WorkflowDefinitionRow, revision: string | undefined, flow: WorkflowFlowData) {
  if (revision && validated.get(definition.id) === revision) return { valid: true, errors: [] };
  const result = validateFlowData(flow);
  if (result.valid && revision) {
    if (validated.size >= 1024) validated.delete(validated.keys().next().value!);
    validated.set(definition.id, revision);
  }
  return result;
}
