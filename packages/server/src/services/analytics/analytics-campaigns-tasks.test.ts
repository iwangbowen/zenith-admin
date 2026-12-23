import { describe, expect, it, vi } from 'vitest';
import type { TaskHandlerRegistration } from '../../lib/task-center/types';
const { registered, run, settle } = vi.hoisted(() => ({
  registered: [] as TaskHandlerRegistration[],
  run: vi.fn(),
  settle: vi.fn(),
}));
vi.mock('../../lib/task-center', () => ({
  registerTaskHandler: (handler: TaskHandlerRegistration) => registered.push(handler),
}));
vi.mock('./analytics-campaign-delivery', () => ({ runCampaignDeliveries: run, settleCampaignDeliveries: settle }));
import { registerAnalyticsTaskHandlers } from './analytics-tasks';

describe('analytics campaign execution', () => {
  it('settles campaign state with the task, without re-sending the entire snapshot on a failure', () => {
    registerAnalyticsTaskHandlers();
    const handler = registered.find((row) => row.taskType === 'analytics-campaign-execute');
    expect(handler?.run).toBe(run);
    expect(handler?.settleInTransaction).toBe(settle);
    expect(handler?.maxAttempts).toBe(1);
  });
});
