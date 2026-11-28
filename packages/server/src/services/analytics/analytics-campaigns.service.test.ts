import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HTTPException } from 'hono/http-exception';

const { select, update, del, count, transaction, persistAsyncTask, freezeCampaignRecipients } = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  count: vi.fn(async () => 0),
  transaction: vi.fn(),
  freezeCampaignRecipients: vi.fn(),
  persistAsyncTask: vi.fn(async () => ({ id: 99, taskType: 'analytics-campaign-execute' })),
}));

vi.mock('../../db', () => ({ db: { select, update, delete: del, $count: count, transaction } }));
vi.mock('../../lib/tenant', async importOriginal => ({ ...await importOriginal<typeof import('../../lib/tenant')>(), tenantScope: () => undefined }));
vi.mock('../../lib/task-center', () => ({ persistAsyncTask }));
vi.mock('./analytics-segments.service', () => ({
  ensureSegmentExists: vi.fn(async (id: number) => ({ id, tenantId: 7, name: '测试分群' })),
}));

vi.mock('./analytics-campaign-recipients', () => ({
  freezeCampaignRecipients,
  countCampaignRecipients: async () => ({ eligible: 2, total: 2, skipped: 0 }),
}));
vi.mock('./analytics-campaign-delivery', () => ({ reconcileCampaignDeliveries: vi.fn() }));

import { executeCampaign, updateCampaign } from './analytics-campaigns.service';

function selectRows(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.limit = vi.fn(() => Object.assign(Promise.resolve(rows), { for: async () => rows }));
  chain.for = vi.fn(async () => rows);
  return chain;
}

function updateReturning(rows: unknown[] = []) {
  const chain: Record<string, unknown> = {};
  chain.set = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.returning = vi.fn(async () => rows);
  update.mockReturnValue(chain);
  return chain;
}

const baseCampaign = {
  id: 1,
  tenantId: 7,
  segmentId: 2,
  name: '触达',
  channel: 'email' as const,
  templateId: 3,
  webhookUrl: null,
  status: 'draft' as const,
  ruleVersion: null,
  snapshotVersion: null,
  totalCount: 0,
  sentCount: 0,
  failedCount: 0,
  lastRunAt: null,
  lastError: null,
  createdBy: 1,
  updatedBy: 1,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('analytics campaigns service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects updating a non-draft campaign', async () => {
    select.mockReturnValue(selectRows([{ ...baseCampaign, status: 'completed' }]));
    await expect(updateCampaign(1, { name: 'new' })).rejects.toThrow(HTTPException);
    expect(update).not.toHaveBeenCalled();
  });

  it('freezes the confirmed snapshot and persists the task before changing status', async () => {
    const locked = { select, update };
    transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run(locked));
    select.mockReturnValueOnce(selectRows([baseCampaign])).mockReturnValueOnce(selectRows([{ id: 3, status: 'enabled' }]))
      .mockReturnValueOnce(selectRows([{ ruleVersion: 2, snapshotRuleVersion: 2, snapshotVersion: 3, snapshotAt: new Date(), status: 'enabled' }]));
    updateReturning();
    await executeCampaign(1, { ruleVersion: 2, snapshotVersion: 3 });
    expect(freezeCampaignRecipients).toHaveBeenCalledWith(locked, baseCampaign);
    expect(persistAsyncTask).toHaveBeenCalledWith(locked, expect.objectContaining({
      taskType: 'analytics-campaign-execute', tenantId: 7, payload: { campaignId: 1 },
    }));
    expect(update).toHaveBeenCalled();
  });

  it('rejects a competing execution while the activity is running', async () => {
    transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run({ select, update }));
    select.mockReturnValueOnce(selectRows([{ ...baseCampaign, status: 'running' }]));
    await expect(executeCampaign(1, { ruleVersion: 2, snapshotVersion: 3 })).rejects.toMatchObject({ status: 409 });
    expect(persistAsyncTask).not.toHaveBeenCalled();
  });
});
