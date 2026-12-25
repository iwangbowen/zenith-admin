import { beforeEach, describe, expect, it, vi } from 'vitest';

const guard = vi.hoisted(() => ({
  check: vi.fn(async () => false),
  isSourceChallenged: vi.fn(async () => false),
  recordFailure: vi.fn(async () => ({
    remaining: 3,
    sourceCount: 1,
    failureCount: 1,
    bursts: [] as const,
  })),
  clear: vi.fn(async () => {}),
  batchRequired: vi.fn(async (keys: string[]) => new Set(keys.slice(0, 1))),
  clearAll: vi.fn(async () => {}),
}));

vi.mock('./redis-session-store', () => ({
  createRedisSessionStore: () => ({}),
}));
vi.mock('./login-challenge-guard', () => ({
  createLoginChallengeGuard: () => guard,
}));
vi.mock('./config', () => ({ config: { redis: { keyPrefix: 'zenith:' } } }));
vi.mock('./logger', () => ({ default: { warn: vi.fn() } }));
vi.mock('./ports/oidc-logout-port', () => ({ emitOidcSessionLogout: vi.fn() }));

import {
  batchLoginChallengeRequired,
  checkLoginGuard,
  clearLoginAttempts,
  isSourceChallenged,
  loginGuardAccountKey,
  recordLoginFailure,
  unlockUser,
} from './session-manager';

const POLICY = {
  maxAttemptsPerSource: 3,
  sourceLimit: 2,
  windowMinutes: 30,
  alert: { enabled: false, sourceThreshold: 3, failureThreshold: 5 },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('管理员登录防护租户作用域', () => {
  it('同名账号在不同租户生成不同账号键，平台账号单独命名空间', () => {
    expect(loginGuardAccountKey('admin', 1)).toBe('t:1:admin');
    expect(loginGuardAccountKey('admin', 2)).toBe('t:2:admin');
    expect(loginGuardAccountKey('admin', null)).toBe('t:platform:admin');
  });

  it('检查/记录/清除/解锁均把租户作用域账号键入 Redis guard', async () => {
    await checkLoginGuard('admin', '1.1.1.1', 1);
    await isSourceChallenged('admin', '1.1.1.1', 2);
    await recordLoginFailure('admin', '1.1.1.1', POLICY, 3);
    await clearLoginAttempts('admin', '1.1.1.1', 4);
    await unlockUser('admin', 5);

    expect(guard.check).toHaveBeenCalledWith('t:1:admin', '1.1.1.1');
    expect(guard.isSourceChallenged).toHaveBeenCalledWith('t:2:admin', '1.1.1.1');
    expect(guard.recordFailure).toHaveBeenCalledWith('t:3:admin', '1.1.1.1', POLICY);
    expect(guard.clear).toHaveBeenCalledWith('t:4:admin', '1.1.1.1');
    expect(guard.clearAll).toHaveBeenCalledWith('t:5:admin');
  });

  it('批量检查把每个用户的租户编码进账号键，并按用户 ID 返回需要验证码的用户', async () => {
    const required = await batchLoginChallengeRequired([
      { id: 11, username: 'admin', tenantId: 1 },
      { id: 22, username: 'admin', tenantId: 2 },
    ]);
    expect(guard.batchRequired).toHaveBeenCalledWith(['t:1:admin', 't:2:admin']);
    expect(required).toEqual(new Set([11]));
  });
});
