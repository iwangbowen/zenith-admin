import { describe, expect, it } from 'vitest';
import type { WorkflowFlowData, WorkflowNodeConfig } from '@zenith/shared/workflow';
import { launchNeedsStarter } from './launch-definition';

const flow = (data: WorkflowNodeConfig): WorkflowFlowData => ({
  nodes: [{ id: 'n', position: { x: 0, y: 0 }, data }],
  edges: [],
});

describe('launch starter context', () => {
  it('keeps the fast path for an unconditional workflow', () => {
    expect(launchNeedsStarter(flow({ key: 'a', label: 'A', type: 'approve' }))).toBe(false);
  });

  it('reads the starter for rule tables or starter-dependent conditions', () => {
    expect(
      launchNeedsStarter(flow({ key: 'gate', label: 'Gate', type: 'routeGateway', decisionRuleKey: 'required' })),
    ).toBe(true);
    const conditional = flow({ key: 'gate', label: 'Gate', type: 'routeGateway' });
    conditional.edges.push({
      id: 'e',
      source: 'n',
      target: 'a',
      condition: { source: 'starter', field: 'role', operator: 'in', value: '5' },
    });
    expect(launchNeedsStarter(conditional)).toBe(true);
  });
});
