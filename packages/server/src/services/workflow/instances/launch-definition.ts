import { onInvalidate } from '../../../lib/invalidation-bus';
import { validateFlowData } from '../../../lib/workflow-engine';
import type { WorkflowDefinitionRow } from '../../../db/schema';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import { flowUsesStarterConditions } from './initiator-select';

const validated = new Map<number, string>();
onInvalidate('workflow_definitions', () => validated.clear());

/** A row revision remains authoritative even if an invalidation notification was missed. */
export function validateLaunchDefinition(
  definition: WorkflowDefinitionRow,
  revision: string | undefined,
  flow: WorkflowFlowData,
) {
  if (revision && validated.get(definition.id) === revision) return { valid: true, errors: [] };
  const result = validateFlowData(flow);
  if (result.valid && revision) {
    if (validated.size >= 1024) validated.delete(validated.keys().next().value!);
    validated.set(definition.id, revision);
  }
  return result;
}

/** A rule table may inspect the starter even when its outgoing edges only reference form values. */
export function launchNeedsStarter(flow: WorkflowFlowData): boolean {
  return (
    flowUsesStarterConditions(flow) ||
    flow.nodes.some(({ data }) => data.type === 'routeGateway' && !!data.decisionRuleKey)
  );
}
