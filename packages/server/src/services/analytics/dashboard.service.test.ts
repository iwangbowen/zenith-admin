import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JwtPayload } from '../../middleware/auth';
import { startOfDayAgo } from '../../lib/datetime';
import { getDashboardCharts, getDashboardStats } from './dashboard.service';

const state = vi.hoisted(() => ({ user: vi.fn(), count: vi.fn(), select: vi.fn(), online: vi.fn() }));

vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return { ...actual, config: { ...actual.config, multiTenantMode: true } };
});
vi.mock('../../db', () => ({ db: { $count: state.count, select: state.select } }));
vi.mock('../../lib/context', () => ({ currentUser: state.user }));
vi.mock('./reports', () => ({ getActiveAdminUserCount: state.online }));

const admin: JwtPayload = { userId: 1, username: 'admin', roles: ['super_admin'], tenantId: null };

describe('dashboard aggregate query cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    state.user.mockReturnValue(admin);
    state.count.mockResolvedValue(5);
    state.online.mockResolvedValue(2);
    state.select.mockReturnValue({ from: () => ({ where: () => ({ groupBy: () => ({ orderBy: async () => [] }) }) }) });
  });

  afterEach(() => vi.useRealTimers());

  it('coalesces same-scope reads, expires them, and checks access before reuse', async () => {
    vi.setSystemTime(new Date('2026-08-01T03:00:00Z'));
    const [first, second] = await Promise.all([getDashboardStats(), getDashboardStats()]);
    expect(first).toEqual({ totalUsers: 5, todayLogins: 5, todayOperations: 5, onlineUsers: 2 });
    expect(second).toEqual(first);
    expect(state.count).toHaveBeenCalledTimes(3);

    state.user.mockReturnValue({ ...admin, viewingTenantId: 20 });
    state.count.mockResolvedValue(8);
    expect((await getDashboardStats()).totalUsers).toBe(8);
    state.user.mockReturnValue(admin);
    expect((await getDashboardStats()).totalUsers).toBe(5);

    vi.advanceTimersByTime(10_001);
    expect((await getDashboardStats()).totalUsers).toBe(8);
    state.user.mockReturnValue({ ...admin, roles: [] });
    await expect(getDashboardStats()).rejects.toMatchObject({ status: 403 });
  });

  it('starts a new chart cache on the next business date', async () => {
    vi.setSystemTime(new Date('2026-09-01T03:00:00Z'));
    const nextDay = startOfDayAgo(-1);
    vi.setSystemTime(nextDay.getTime() - 1_500);
    const [first, second] = await Promise.all([getDashboardCharts(), getDashboardCharts()]);
    expect(second).toEqual(first);
    expect(state.select).toHaveBeenCalledTimes(2);

    vi.setSystemTime(nextDay);
    const updated = await getDashboardCharts();
    expect(updated.loginTrend.at(-1)?.date).not.toBe(first.loginTrend.at(-1)?.date);
    expect(state.select).toHaveBeenCalledTimes(4);
  });
});
