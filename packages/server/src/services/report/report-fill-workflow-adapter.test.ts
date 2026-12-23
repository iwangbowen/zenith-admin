import { describe, expect, it, vi } from 'vitest';
import type { WorkflowInstance } from '@zenith/shared/workflow';
import type { DbTransaction } from '../../db/types';
import { reportFillWorkflowAdapter } from './report-fill-workflow-adapter';

const { queue } = vi.hoisted(() => ({ queue: vi.fn() }));
vi.mock('./report-fill-task.service', () => ({ queueApprovedReportFill: queue }));

function executorReturning(...rows: unknown[][]) {
  const set = vi.fn(() => ({ where: () => ({ returning: async () => rows.shift() ?? [] }) }));
  return { set, tx: { update: () => ({ set }) } as unknown as DbTransaction };
}

function instance(status: WorkflowInstance['status']): WorkflowInstance {
  return { id: 99, bizId: '11', status, tenantId: 7 } as WorkflowInstance;
}

describe('report fill workflow adapter', () => {
  it('queues consumption in the outcome transaction only for the winning approved update', async () => {
    queue.mockReset();
    const record = { id: 11, templateId: 7, tenantId: 7 };
    const { tx, set } = executorReturning([record], []);
    await reportFillWorkflowAdapter.onOutcomeInTransaction!(tx, instance('approved'), 3, '同意');
    await reportFillWorkflowAdapter.onOutcomeInTransaction!(tx, instance('approved'), 3, '同意');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'approved', reviewedBy: 3, reviewComment: '同意' }),
    );
    expect(queue).toHaveBeenCalledExactlyOnceWith(tx, record);
  });

  it('maps a system rejection to a non-consumable result without a user foreign key', async () => {
    queue.mockReset();
    const { tx, set } = executorReturning([{ id: 11 }]);
    await reportFillWorkflowAdapter.onOutcomeInTransaction!(tx, instance('rejected'), 0, '缺少审批人');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'rejected', reviewedBy: null, reviewComment: '缺少审批人' }),
    );
    expect(queue).not.toHaveBeenCalled();
  });

  it('keeps a returned workflow in the current approval round', async () => {
    const { tx, set } = executorReturning();
    await reportFillWorkflowAdapter.onOutcomeInTransaction!(tx, instance('returned'), 3);
    expect(set).not.toHaveBeenCalled();
  });
});
