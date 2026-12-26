/**
 * 认证路由回归：DB / Redis / 会话 / 设置 / 邮件 / 日志使用 mock；
 * JWT 用固定测试密钥签名，与 config.jwtSecret mock 对齐。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { sign } from 'hono/jwt';
import { contextStorage } from 'hono/context-storage';

const TEST_JWT_SECRET = 'unit-test-only-fake-secret-do-not-use-in-production';

// ─── Mocks（必须在 import 模块前声明，vitest 会 hoist） ───────────────────────
vi.mock('../../config', () => ({
  config: {
    jwtSecret: 'unit-test-only-fake-secret-do-not-use-in-production',
    jwtRefreshSecret: 'unit-test-only-fake-refresh-secret',
    port: 3300,
    databaseUrl: 'mock://localhost/test',
    multiTenantMode: false,
    redis: { keyPrefix: 'test:' },
    log: { level: 'silent', dir: 'logs', maxFiles: '30d' },
    oauth: { github: {}, dingtalk: {}, wechatWork: {}, callbackBaseUrl: '' },
    trustedProxyCidrs: [],
  },
}));

vi.mock('../../db', () => {
  const db = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    $count: vi.fn(),
    transaction: vi.fn(async (callback: (tx: typeof db) => unknown) => callback(db)),
    query: {
      users: { findFirst: vi.fn(), findMany: vi.fn() },
      userApiTokens: { findFirst: vi.fn() },
    },
  };
  return { db, withDbExecutor: async (_tx: unknown, fn: () => Promise<unknown>) => fn() };
});

vi.mock('../../lib/command-kernel/execute', () => ({
  executeSyncCommand: async ({ run }: { run: (ctx: { tx: unknown }) => Promise<unknown> }) => {
    const outcome = (await run({ tx: {} })) as { data: unknown; message?: string; status?: number };
    return {
      commandId: 'test-command',
      replayed: false,
      status: outcome.status ?? 200,
      message: outcome.message ?? 'success',
      data: outcome.data ?? null,
      resourceRef: null,
    };
  },
}));

vi.mock('../../lib/redis', () => ({
  default: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    exists: vi.fn(),
    expire: vi.fn(),
    scan: vi.fn(),
    // rate-limit 中间件（hono-rate-limiter）在模块加载时构造 RedisStore → 调用 script('LOAD')；
    // 新版会在构造期即加载脚本，故 mock 必须提供这些方法，否则 RedisStore 构造抛错导致路由 import 失败。
    script: vi.fn().mockResolvedValue('mock-sha'),
    evalsha: vi.fn().mockResolvedValue([1, 60]),
    decr: vi.fn().mockResolvedValue(0),
    // 登录验证码答案存 Redis（setex 写入 / getdel 一次性消费）
    setex: vi.fn().mockResolvedValue('OK'),
    getdel: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../../lib/session-manager', () => ({
  generateTokenId: () => 'mock-token-id',
  registerSession: vi.fn(),
  grantRefresh: vi.fn(),
  consumeRefreshGrant: vi.fn().mockResolvedValue(true),
  getSession: vi.fn().mockResolvedValue(null),
  // touchSession 必须返回 true：返回 falsy 会触发 authMiddleware 的会话懒重注册分支，
  // 额外消费一次 db.select mock 队列，导致依赖队列顺序的用例错位失败
  touchSession: vi.fn().mockResolvedValue(true),
  isTokenBlacklisted: vi.fn().mockResolvedValue(false),
  getTokenRevocation: vi.fn().mockResolvedValue(null),
  forceLogout: vi.fn(),
  forceLogoutAllByUser: vi.fn().mockResolvedValue([]),
  forceLogoutAllByUserExcept: vi.fn().mockResolvedValue([]),
  removeSession: vi.fn(),
  checkLoginGuard: vi.fn().mockResolvedValue(false),
  isSourceChallenged: vi.fn().mockResolvedValue(false),
  recordLoginFailure: vi.fn(),
  clearLoginAttempts: vi.fn(),
  getOnlineSessions: vi.fn().mockResolvedValue([]),
  listUserSessions: vi.fn().mockResolvedValue([]),
  revokeSessions: vi.fn().mockResolvedValue([]),
  unlockUser: vi.fn(),
}));

vi.mock('../../lib/settings', async () => {
  const { SETTINGS_MODULES } = await import('@zenith/shared/settings');
  return {
    // 运行时设置：全部按 schema 默认值返回（验证码关闭、注册关闭、密码不过期）
    getSettings: vi.fn(async (module: keyof typeof SETTINGS_MODULES) => SETTINGS_MODULES[module].schema.parse({})),
  };
});

vi.mock('../../lib/email', () => ({
  sendMail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../middleware/logger', () => ({
  // oxlint-disable-next-line typescript/no-explicit-any
  httpLogger: async (_c: any, next: () => Promise<void>) => next(),
}));

// 限流中间件依赖 hono-rate-limiter 的 RedisStore（构造期加载 Lua 脚本 + 请求期 evalsha）。
// 单测聚焦认证逻辑本身，将三个限流器 mock 为 passthrough，避免脚本行为与 redis mock 漂移导致 500。
vi.mock('../../middleware/rate-limit', () => ({
  // oxlint-disable-next-line typescript/no-explicit-any
  authRateLimit: async (_c: any, next: () => Promise<void>) => next(),
  // oxlint-disable-next-line typescript/no-explicit-any
  captchaRateLimit: async (_c: any, next: () => Promise<void>) => next(),
  // oxlint-disable-next-line typescript/no-explicit-any
  sensitiveRateLimit: async (_c: any, next: () => Promise<void>) => next(),
}));

vi.mock('../../lib/permissions', () => ({
  isSuperAdmin: vi.fn().mockReturnValue(false),
  getUserPermissions: vi.fn().mockResolvedValue(['user:read']),
  getUserPermissionBoundary: vi.fn().mockResolvedValue(null),
  clearUserPermissionCache: vi.fn(),
}));

// ─── Imports（在 mock 声明之后） ──────────────────────────────────────────────
import { db } from '../../db';
import authRoutes from './auth';
import { refreshAccessToken } from '../../services/identity/auth.service';
import { checkLoginGuard, recordLoginFailure } from '../../lib/session-manager';
import { verifyToken } from '../../lib/jwt';
import { resetAdminSubjectCache, authMiddleware } from '../../middleware/auth';
import { dispatchInvalidation } from '../../lib/invalidation-bus';
import { isSuperAdmin } from '../../lib/permissions';
import { getSettings } from '../../lib/settings';
import redis from '../../lib/redis';
import { SETTINGS_MODULES } from '@zenith/shared/settings';

const dbMock = vi.mocked(db);

// ─── 工具：可 await 的链式 query builder mock ─────────────────────────────────
// oxlint-disable-next-line typescript/no-explicit-any
function createChain(result: unknown[]): any {
  const chain: Record<string, unknown> = {};
  const methods = [
    'from',
    'where',
    'innerJoin',
    'leftJoin',
    'limit',
    'offset',
    'orderBy',
    'groupBy',
    'values',
    'set',
    'returning',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  chain.catch = (fn: (e: unknown) => unknown) => Promise.resolve(result).catch(fn);
  chain.finally = (fn: () => void) => Promise.resolve(result).finally(fn);
  return chain;
}

function activeAdminSubject(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    username: 'admin',
    status: 'enabled',
    tenantId: null,
    tenantStatus: null,
    tenantExpireAt: null,
    ...overrides,
  };
}

// ─── 工具：生成测试用 JWT ──────────────────────────────────────────────────────
async function makeToken(payload: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    {
      userId: 1,
      username: 'admin',
      roles: ['admin'],
      tenantId: null,
      jti: 'test-jti',
      iat: now,
      exp: now + 3600,
      ...payload,
    },
    TEST_JWT_SECRET,
    'HS256',
  );
}

// ─── 测试应用 ─────────────────────────────────────────────────────────────────
function buildApp() {
  const app = new Hono();
  app.use('*', contextStorage());
  app.route('/api/auth', authRoutes);
  // 与 src/index.ts 保持一致的 HTTPException 全局处理
  // oxlint-disable-next-line typescript/no-explicit-any
  app.onError((err: any, c) => {
    if (err instanceof HTTPException) {
      return c.json({ code: err.status, message: err.message, data: null }, err.status);
    }
    return c.json({ code: 500, message: '服务器内部错误', data: null }, 500);
  });
  return app;
}

// ─── Setup ───────────────────────────────────────────────────────────────────
beforeEach(() => {
  vi.clearAllMocks();
  // authMiddleware 对每个 JWT 做用户 / 租户实时校验；权威行带进程内副本，逐用例清空以免串台
  resetAdminSubjectCache();
  dbMock.select.mockReturnValue(createChain([activeAdminSubject()]));
});

// ─── Tests ────────────────────────────────────────────────────────────────────
describe('GET /api/auth/captcha', () => {
  it('验证码关闭时返回 enabled: false 与当前 provider，且禁用缓存', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/captcha');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({
      enabled: false,
      provider: 'math',
      captchaId: '',
      svg: '',
      slider: null,
    });
  });

  it('滑动拼图开启时返回背景图与拼图块，不泄漏目标坐标', async () => {
    vi.mocked(getSettings).mockResolvedValueOnce({
      ...SETTINGS_MODULES.auth.schema.parse({}),
      captchaEnabled: true,
      captchaProvider: 'slider',
      captchaComplexity: 'medium',
    });
    const app = buildApp();
    const res = await app.request('/api/auth/captcha');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({
      enabled: true,
      provider: 'slider',
      svg: '',
    });
    expect(body.data.slider.image).toMatch(/^data:image\/png;base64,/);
    expect(body.data.slider.pieceImage).toMatch(/^data:image\/png;base64,/);
    expect(body.data.slider).not.toHaveProperty('targetX');
    expect(body.data.slider).not.toHaveProperty('tolerance');
  });
});

describe('POST /api/auth/captcha/verify', () => {
  const post = (payload: unknown) => ({
    method: 'POST' as const,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  it('滑块偏移正确时签发一次性凭证并禁用缓存', async () => {
    vi.mocked(redis.getdel).mockResolvedValueOnce(
      JSON.stringify({ provider: 'slider', targetX: 120, tolerance: 6, issuedAt: Date.now() }),
    );
    const app = buildApp();
    const res = await app.request(
      '/api/auth/captcha/verify',
      post({ captchaId: 'slider-1', captchaOffset: 122, captchaDurationMs: 500 }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.data.verified).toBe(true);
    expect(body.data.captchaToken).toBeTruthy();
    expect(redis.setex).toHaveBeenCalledWith(expect.stringContaining('captcha:proof:'), 5 * 60, 'slider-1');
  });

  it('偏移错误时返回 verified:false 与新挑战', async () => {
    vi.mocked(redis.getdel).mockResolvedValueOnce(
      JSON.stringify({ provider: 'slider', targetX: 120, tolerance: 6, issuedAt: Date.now() }),
    );
    const app = buildApp();
    const res = await app.request(
      '/api/auth/captcha/verify',
      post({ captchaId: 'slider-1', captchaOffset: 200, captchaDurationMs: 500 }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({ verified: false, message: '验证码错误或已过期' });
    expect(body.data.challenge).toMatchObject({ provider: 'math', slider: null });
    expect(body.data.challenge.svg).toContain('<svg');
  });

  it('缺少验证码答案时参数校验失败', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/captcha/verify', post({ captchaId: 'slider-1' }));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/login - 全局滑动验证码', () => {
  const post = (payload: unknown) => ({
    method: 'POST' as const,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const CREDENTIALS = { username: 'alice', password: 'secret123' };

  it('开启后缺少滑块验证码 → 400 请输入验证码', async () => {
    vi.mocked(getSettings).mockResolvedValueOnce({
      ...SETTINGS_MODULES.auth.schema.parse({}),
      captchaEnabled: true,
      captchaProvider: 'slider',
    });
    const app = buildApp();
    const res = await app.request('/api/auth/login', post(CREDENTIALS));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.message).toBe('请输入验证码');
  });

  it('滑块偏移错误 → 400 验证码错误或已过期', async () => {
    vi.mocked(getSettings).mockResolvedValueOnce({
      ...SETTINGS_MODULES.auth.schema.parse({}),
      captchaEnabled: true,
      captchaProvider: 'slider',
    });
    const app = buildApp();
    const res = await app.request(
      '/api/auth/login',
      post({ ...CREDENTIALS, captchaId: 'slider-1', captchaOffset: 120, captchaDurationMs: 500 }),
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.message).toBe('验证码错误或已过期');
  });
});

describe('POST /api/auth/login - 失败防护', () => {
  const post = (payload: unknown) => ({
    method: 'POST' as const,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const CREDENTIALS = { username: 'alice', password: 'secret123' };

  it('该来源需要验证码时返回验证码挑战（200，不锁定账号、不查库）', async () => {
    vi.mocked(checkLoginGuard).mockResolvedValueOnce(true);
    const app = buildApp();
    const res = await app.request('/api/auth/login', post(CREDENTIALS));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ captchaRequired: true, provider: 'math', slider: null });
    expect(body.data.svg).toContain('<svg');
    // 挑战在凭据校验之前返回：既不算一次失败，也不锁定账号
    expect(recordLoginFailure).not.toHaveBeenCalled();
  });

  it('失败防线在滑动拼图模式下返回滑块挑战', async () => {
    const authDefaults = SETTINGS_MODULES.auth.schema.parse({});
    vi.mocked(getSettings)
      .mockResolvedValueOnce({ ...authDefaults, captchaProvider: 'slider' })
      .mockResolvedValueOnce(SETTINGS_MODULES.identitySecurity.schema.parse({}))
      .mockResolvedValueOnce({ ...authDefaults, captchaProvider: 'slider' });
    vi.mocked(checkLoginGuard).mockResolvedValueOnce(true);
    const app = buildApp();
    const res = await app.request('/api/auth/login', post(CREDENTIALS));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({ captchaRequired: true, provider: 'slider', svg: '' });
    expect(body.data.slider.image).toMatch(/^data:image\/png;base64,/);
  });

  it('携带的验证码校验失败 → 400 验证码错误或已过期', async () => {
    vi.mocked(checkLoginGuard).mockResolvedValueOnce(true);
    const app = buildApp();
    const res = await app.request(
      '/api/auth/login',
      post({ ...CREDENTIALS, captchaId: 'captcha-1', captchaCode: '9999' }),
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.message).toBe('验证码错误或已过期');
  });
});

describe('POST /api/auth/login - 参数校验', () => {
  it('body 为空时返回 400', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe(400);
  });

  it('username 过短时返回 400', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '', password: 'pass' }),
    });
    expect(res.status).toBe(400);
  });

  it('password 缺失时返回 400', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/auth/me - 认证中间件', () => {
  it('无 Authorization 头 → 401', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/me');
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.code).toBe(401);
    expect(body.message).toBe('未登录');
  });

  it('无效 JWT → 401', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/me', {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.code).toBe(401);
  });

  it('过期的 JWT → 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expiredToken = await sign(
      { userId: 1, username: 'admin', roles: ['admin'], tenantId: null, iat: now - 10, exp: now - 1 },
      TEST_JWT_SECRET,
      'HS256',
    );
    const app = buildApp();
    const res = await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    expect(res.status).toBe(401);
  });

  it('有效 JWT 但用户不存在 → 404', async () => {
    const token = await makeToken();
    dbMock.select.mockReturnValueOnce(createChain([])); // users 查询 → 空

    const app = buildApp();
    const res = await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.code).toBe(401);
    expect(body.message).toBe('用户不存在');
  });

  it('用户被禁用 → 403，旧 access token 立即失效', async () => {
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ status: 'disabled' })]));
    const token = await makeToken();
    const res = await buildApp().request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('账号已被禁用');
  });

  it('租户被禁用 → 403，旧 access token 立即失效', async () => {
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'disabled' })]));
    const token = await makeToken({ tenantId: 9 });
    const res = await buildApp().request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('租户已被禁用或过期');
  });

  it('租户已过期 → 403，旧 access token 立即失效', async () => {
    dbMock.select.mockReturnValueOnce(
      createChain([
        activeAdminSubject({
          tenantId: 9,
          tenantStatus: 'enabled',
          tenantExpireAt: new Date(Date.now() - 1000),
        }),
      ]),
    );
    const token = await makeToken({ tenantId: 9 });
    const res = await buildApp().request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('租户已被禁用或过期');
  });

  it('JWT 租户声明漂移 → 401', async () => {
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'enabled' })]));
    const token = await makeToken({ tenantId: null });
    const res = await buildApp().request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
    expect((await res.json()).message).toBe('登录状态已失效，请重新登录');
  });

  it('有效 JWT + 用户存在 → 200 返回用户信息', async () => {
    const token = await makeToken({ userId: 1 });
    const now = new Date();
    const mockUser = {
      id: 1,
      username: 'admin',
      nickname: '管理员',
      email: 'admin@zenith.com',
      password: 'hashed',
      avatar: null,
      phone: null,
      status: 'enabled',
      departmentId: null,
      tenantId: null,
      remark: null,
      lastLoginAt: null,
      lastLoginIp: null,
      passwordUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // getMyProfile 第一个查询走 RQB（db.query.users.findFirst，with department/userPositions/userRoles）；
    // 必须提供 userPositions/department，否则 user.userPositions.map(...) 在 undefined 上抛错 → 500。
    (dbMock.query.users.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...mockUser,
      userRoles: [],
      userPositions: [],
      department: null,
    });
    // getMyProfile 末尾查询最近登录日志（db.select），返回空数组即可（latestLogin = null）
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject()])).mockReturnValueOnce(createChain([]));

    const app = buildApp();
    const res = await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.username).toBe('admin');
    expect(body.data).not.toHaveProperty('password'); // 密码字段不应暴露
  });

  it('会员 token（type=member）访问管理端 → 401 无效的访问令牌（反向隔离）', async () => {
    const token = await makeToken({ type: 'member', memberId: 1 });
    const app = buildApp();
    const res = await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.message).toBe('无效的访问令牌');
  });
});

describe('PUT /api/auth/profile - 返回完整登录态快照', () => {
  it('平台超管切换租户视角下更新资料，响应保留 viewingTenantId 等上下文', async () => {
    const now = new Date();
    const token = await makeToken({ roles: ['super_admin'], viewingTenantId: 11 });
    const updatedUser = {
      id: 1,
      username: 'admin',
      nickname: '管理员',
      email: 'admin@zenith.dev',
      password: 'hashed',
      avatar: null,
      phone: null,
      status: 'enabled',
      departmentId: null,
      tenantId: null,
      remark: null,
      lastLoginAt: null,
      lastLoginIp: null,
      passwordUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // 鉴权：主体行 + 视角租户活性；随后是邮箱查重、更新、getMyProfile 的角色与最近登录查询
    vi.mocked(isSuperAdmin).mockReturnValueOnce(true);
    dbMock.select
      .mockReturnValueOnce(createChain([activeAdminSubject()]))
      .mockReturnValueOnce(createChain([{ status: 'enabled', expireAt: null }]))
      .mockReturnValueOnce(createChain([]))
      .mockReturnValueOnce(createChain([]));
    dbMock.update.mockReturnValueOnce(createChain([updatedUser]));
    (dbMock.query.users.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...updatedUser,
      userRoles: [],
      userPositions: [],
      department: null,
    });

    const app = buildApp();
    const res = await app.request('/api/auth/profile', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({ nickname: '管理员', email: 'admin@zenith.dev' }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.viewingTenantId).toBe(11);
    expect(body.data.username).toBe('admin');
    expect(body.data.roles).toEqual([]);
    expect(body.data).not.toHaveProperty('password');
  });
});

/**
 * 主体权威行的进程内副本：命中即零查询，失效由 `cache_invalidate` 总线（users / tenants 触发器）驱动。
 * 用只挂 authMiddleware 的探针路由计数 db.select，排除业务 handler 自身的查询。
 */
describe('authMiddleware - 主体校验缓存', () => {
  function buildProbeApp() {
    const app = new Hono();
    app.use('*', contextStorage());
    app.use('/probe', authMiddleware);
    app.get('/probe', (c) => c.json({ user: c.get('user') }, 200));
    return app;
  }

  async function probe(app: Hono, token: string) {
    return app.request('/probe', { headers: { Authorization: `Bearer ${token}` } });
  }

  it('同一用户连续请求只回源一次；不同用户各自回源', async () => {
    const app = buildProbeApp();
    const tokenA = await makeToken({ userId: 1 });
    const tokenB = await makeToken({ userId: 2, username: 'bob' });

    expect((await probe(app, tokenA)).status).toBe(200);
    expect((await probe(app, tokenA)).status).toBe(200);
    expect((await probe(app, tokenA)).status).toBe(200);
    expect(dbMock.select).toHaveBeenCalledTimes(1);

    expect((await probe(app, tokenB)).status).toBe(200);
    expect(dbMock.select).toHaveBeenCalledTimes(2);
  });

  it('并发冷加载单飞：同一用户的并发请求共用一条查询', async () => {
    const app = buildProbeApp();
    const token = await makeToken({ userId: 1 });

    const responses = await Promise.all(Array.from({ length: 8 }, () => probe(app, token)));

    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('users 触发器广播（key=userId）→ 仅该用户下一请求回源，读到禁用即拒绝', async () => {
    const app = buildProbeApp();
    const tokenA = await makeToken({ userId: 1 });
    const tokenB = await makeToken({ userId: 2, username: 'bob' });
    await probe(app, tokenA);
    await probe(app, tokenB);
    expect(dbMock.select).toHaveBeenCalledTimes(2);

    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ status: 'disabled' })]));
    dispatchInvalidation({ topic: 'users', key: '1' });

    const denied = await probe(app, tokenA);
    expect(denied.status).toBe(403);
    expect((await denied.json()).message).toBe('账号已被禁用');
    // 用户 2 的副本未受影响
    expect((await probe(app, tokenB)).status).toBe(200);
    expect(dbMock.select).toHaveBeenCalledTimes(3);
  });

  it('tenants 触发器广播 → 全部主体副本清空，租户停用立即生效', async () => {
    const app = buildProbeApp();
    const token = await makeToken({ userId: 1, tenantId: 9 });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'enabled' })]));
    expect((await probe(app, token)).status).toBe(200);

    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'disabled' })]));
    dispatchInvalidation({ topic: 'tenants', key: '9' });

    const denied = await probe(app, token);
    expect(denied.status).toBe(403);
    expect((await denied.json()).message).toBe('租户已被禁用或过期');
    expect(dbMock.select).toHaveBeenCalledTimes(2);
  });

  it('缓存的是原始行：租户 expireAt 到点后即使命中缓存也拒绝', async () => {
    const app = buildProbeApp();
    const token = await makeToken({ userId: 1, tenantId: 9 });
    // 200ms 后过期；首次请求可用，第二次请求仍在缓存有效期（5s）内、但应因到期被拒
    dbMock.select.mockReturnValueOnce(
      createChain([
        activeAdminSubject({
          tenantId: 9,
          tenantStatus: 'enabled',
          tenantExpireAt: new Date(Date.now() + 200),
        }),
      ]),
    );
    expect((await probe(app, token)).status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 250));
    const denied = await probe(app, token);
    expect(denied.status).toBe(403);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('不存在的用户同样缓存，伪造 / 已删除主体不会反复回源', async () => {
    const app = buildProbeApp();
    const token = await makeToken({ userId: 404 });
    dbMock.select.mockReturnValue(createChain([]));

    expect((await probe(app, token)).status).toBe(401);
    expect((await probe(app, token)).status).toBe(401);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('resetAdminSubjectCache 清空后重新回源', async () => {
    const app = buildProbeApp();
    const token = await makeToken({ userId: 1 });
    await probe(app, token);
    expect(dbMock.select).toHaveBeenCalledTimes(1);

    resetAdminSubjectCache();
    await probe(app, token);
    expect(dbMock.select).toHaveBeenCalledTimes(2);
  });
});

/**
 * API Token（zat_ 前缀）路径的主体副本：令牌行 + 角色码按 hash 键缓存，
 * 用户 / 租户活性复用 JWT 路径的 subjectRows（同一失效链路）。
 */
describe('authMiddleware - API Token 主体副本', () => {
  const findApiToken = vi.mocked(db.query.userApiTokens.findFirst);
  const RAW_TOKEN = 'zat_0123456789abcdef0123456789abcdef0123456789abcdef';

  function apiTokenRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 42,
      userId: 1,
      expiresAt: null,
      lastUsedAt: new Date(),
      user: {
        userRoles: [{ role: { code: 'ops', status: 'enabled' } }, { role: { code: 'legacy', status: 'disabled' } }],
      },
      ...overrides,
    };
  }

  function buildProbeApp() {
    const app = new Hono();
    app.use('*', contextStorage());
    app.use('/probe', authMiddleware);
    app.get('/probe', (c) => c.json({ user: c.get('user') }, 200));
    return app;
  }

  async function probe(app: Hono, raw = RAW_TOKEN) {
    return app.request('/probe', { headers: { Authorization: `Bearer ${raw}` } });
  }

  beforeEach(() => {
    // oxlint-disable-next-line typescript/no-explicit-any
    findApiToken.mockResolvedValue(apiTokenRow() as any);
  });

  it('同一令牌连续请求只回源一次；角色码只保留启用角色，主体行走 subjectRows', async () => {
    const app = buildProbeApp();

    const first = await probe(app);
    expect(first.status).toBe(200);
    expect((await first.json()).user).toMatchObject({
      userId: 1,
      username: 'admin',
      roles: ['ops'],
      tenantId: null,
      authType: 'apiToken',
      apiTokenId: 42,
    });

    expect((await probe(app)).status).toBe(200);
    expect((await probe(app)).status).toBe(200);
    expect(findApiToken).toHaveBeenCalledTimes(1);
    // 用户 / 租户权威行：一次 select（subjectRows），令牌行本身不再关联 users / tenants
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('并发冷加载单飞：同一令牌的并发请求共用一条查询', async () => {
    const app = buildProbeApp();
    const responses = await Promise.all(Array.from({ length: 8 }, () => probe(app)));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(findApiToken).toHaveBeenCalledTimes(1);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('不存在的令牌同样缓存为空，伪造令牌不会反复回源', async () => {
    const app = buildProbeApp();
    findApiToken.mockResolvedValue(undefined);
    expect((await probe(app, 'zat_forged')).status).toBe(401);
    expect((await probe(app, 'zat_forged')).status).toBe(401);
    expect(findApiToken).toHaveBeenCalledTimes(1);
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('缓存的是原始行：expiresAt 到点后即使命中缓存也拒绝', async () => {
    const app = buildProbeApp();
    // oxlint-disable-next-line typescript/no-explicit-any
    findApiToken.mockResolvedValue(apiTokenRow({ expiresAt: new Date(Date.now() + 200) }) as any);
    expect((await probe(app)).status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 250));
    const denied = await probe(app);
    expect(denied.status).toBe(401);
    expect((await denied.json()).message).toBe('API Token 无效或已过期');
    expect(findApiToken).toHaveBeenCalledTimes(1);
  });

  it('user_api_tokens 触发器广播 → 令牌副本清空，删除后的令牌下一请求即拒绝', async () => {
    const app = buildProbeApp();
    expect((await probe(app)).status).toBe(200);

    findApiToken.mockResolvedValue(undefined);
    dispatchInvalidation({ topic: 'user_api_tokens', key: '42' });

    expect((await probe(app)).status).toBe(401);
    expect(findApiToken).toHaveBeenCalledTimes(2);
  });

  it('users 触发器广播 → 用户禁用与角色变更对 API Token 立即生效', async () => {
    const app = buildProbeApp();
    expect((await probe(app)).status).toBe(200);

    // 角色被回收：令牌副本随 users 广播清空并重读角色
    // oxlint-disable-next-line typescript/no-explicit-any
    findApiToken.mockResolvedValue(apiTokenRow({ user: { userRoles: [] } }) as any);
    dispatchInvalidation({ topic: 'users', key: '1' });
    const downgraded = await probe(app);
    expect(downgraded.status).toBe(200);
    expect((await downgraded.json()).user.roles).toEqual([]);

    // 账号禁用：主体行与 JWT 路径同一副本、同一判定
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ status: 'disabled' })]));
    dispatchInvalidation({ topic: 'users', key: '1' });
    const denied = await probe(app);
    expect(denied.status).toBe(401);
    expect((await denied.json()).message).toBe('API Token 无效或已过期');
  });

  it('所属租户停用 → 拒绝（tenants 广播清空全部副本）', async () => {
    const app = buildProbeApp();
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'enabled' })]));
    const ok = await probe(app);
    expect(ok.status).toBe(200);
    expect((await ok.json()).user.tenantId).toBe(9);

    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'disabled' })]));
    dispatchInvalidation({ topic: 'tenants', key: '9' });
    expect((await probe(app)).status).toBe(401);
  });

  it('最近使用时间按 5 分钟节流回写，TTL 内的后续命中不再重复发起 UPDATE', async () => {
    const app = buildProbeApp();
    // oxlint-disable-next-line typescript/no-explicit-any
    findApiToken.mockResolvedValue(apiTokenRow({ lastUsedAt: null }) as any);
    dbMock.update.mockReturnValue(createChain([]));

    await probe(app);
    await probe(app);
    await probe(app);
    expect(dbMock.update).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/auth/logout-by-refresh - 账号切换器注销停靠账号', () => {
  it('缺少 refreshToken → 400', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/logout-by-refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it('无效 refresh token → 401', async () => {
    const app = buildApp();
    const res = await app.request('/api/auth/logout-by-refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: 'not-a-jwt' }),
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.code).toBe(401);
  });

  it('access token 冒充 refresh token → 401', async () => {
    const accessToken = await makeToken(); // 无 type: 'refresh'
    const app = buildApp();
    const res = await app.request('/api/auth/logout-by-refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: accessToken }),
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.message).toBe('无效的 refresh token');
  });

  it('有效 refresh token → 200 并按 jti 移除会话', async () => {
    const refreshToken = await makeToken({ type: 'refresh', jti: 'parked-jti' });
    dbMock.insert.mockReturnValue(createChain([])); // recordLoginLog 写登录日志

    const app = buildApp();
    const res = await app.request('/api/auth/logout-by-refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.code).toBe(0);
    const { removeSession } = await import('../../lib/session-manager');
    expect(vi.mocked(removeSession)).toHaveBeenCalledWith('parked-jti');
  });
});

describe('refreshAccessToken - 授权消费与轮换', () => {
  it('refresh 授权已被登出 / 轮换消费 → 401，且不再查库', async () => {
    const token = await makeToken({ type: 'refresh', jti: 'consumed-jti' });
    const sm = await import('../../lib/session-manager');
    vi.mocked(sm.consumeRefreshGrant).mockResolvedValueOnce(false);
    await expect(refreshAccessToken(token)).rejects.toMatchObject({
      status: 401,
      message: '登录状态已失效，请重新登录',
    });
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('jti 已拉黑（被挤下线）→ 401，且响应带机读原因与精确文案', async () => {
    const token = await makeToken({ type: 'refresh', jti: 'revoked-jti' });
    const sm = await import('../../lib/session-manager');
    vi.mocked(sm.getTokenRevocation).mockResolvedValueOnce('concurrent-login');
    await expect(refreshAccessToken(token)).rejects.toMatchObject({
      status: 401,
      reason: 'concurrent-login',
      message: '您的账号已在其他设备登录，当前会话已退出',
    });
    expect(vi.mocked(sm.consumeRefreshGrant)).not.toHaveBeenCalled();
  });

  it('缺少 jti 的 refresh token → 401', async () => {
    const token = await makeToken({ type: 'refresh', jti: undefined });
    await expect(refreshAccessToken(token)).rejects.toMatchObject({ status: 401, message: '无效的 refresh token' });
  });

  it('合法 refresh → 消费旧授权、签发新 jti 的 access + refresh，旧 jti 吊销', async () => {
    const token = await makeToken({ type: 'refresh', jti: 'old-jti' });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject()]));
    (dbMock.query.users.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      userRoles: [
        {
          role: {
            id: 1,
            name: 'Admin',
            code: 'admin',
            status: 'enabled',
            description: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
    });

    const result = await refreshAccessToken(token, { ip: '127.0.0.1', ua: 'UA' });

    const sm = await import('../../lib/session-manager');
    expect(vi.mocked(sm.consumeRefreshGrant)).toHaveBeenCalledWith('old-jti');
    expect(vi.mocked(sm.grantRefresh)).toHaveBeenCalledWith('mock-token-id');
    expect(vi.mocked(sm.removeSession)).toHaveBeenCalledWith('old-jti', 'rotated');
    expect(vi.mocked(sm.registerSession)).toHaveBeenCalledWith(
      expect.objectContaining({ tokenId: 'mock-token-id', userId: 1, client: 'web' }),
    );
    const access = await verifyToken<{ jti: string; type?: string }>(result.accessToken);
    const refresh = await verifyToken<{ jti: string; type?: string }>(result.refreshToken);
    expect(access.jti).toBe('mock-token-id');
    expect(access.type).toBeUndefined();
    expect(refresh).toMatchObject({ type: 'refresh', jti: 'mock-token-id' });
  });

  it('授权消费后账号被禁用 → 403，且旧 jti 被吊销（不留半开会话）', async () => {
    const token = await makeToken({ type: 'refresh', jti: 'old-jti' });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ status: 'disabled' })]));
    await expect(refreshAccessToken(token)).rejects.toMatchObject({ status: 403 });
    const sm = await import('../../lib/session-manager');
    expect(vi.mocked(sm.removeSession)).toHaveBeenCalledWith('old-jti');
  });
});

describe('refreshAccessToken - 实时主体与租户状态', () => {
  it('管理员已被禁用 → 403，旧 refresh token 不能续签', async () => {
    const token = await makeToken({ type: 'refresh' });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ status: 'disabled' })]));
    await expect(refreshAccessToken(token)).rejects.toMatchObject({ status: 403, message: '账号已被禁用' });
  });

  it('管理员所在租户被禁用 → 403，旧 refresh token 不能续签', async () => {
    const token = await makeToken({ type: 'refresh', tenantId: 9 });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'disabled' })]));
    await expect(refreshAccessToken(token)).rejects.toMatchObject({ status: 403, message: '租户已被禁用或过期' });
  });

  it('管理员 refresh 的租户声明漂移 → 401', async () => {
    const token = await makeToken({ type: 'refresh', tenantId: null });
    dbMock.select.mockReturnValueOnce(createChain([activeAdminSubject({ tenantId: 9, tenantStatus: 'enabled' })]));
    await expect(refreshAccessToken(token)).rejects.toMatchObject({
      status: 401,
      message: '登录状态已失效，请重新登录',
    });
  });

  it('管理员 refresh 的租户已过期 → 403', async () => {
    const token = await makeToken({ type: 'refresh', tenantId: 9 });
    dbMock.select.mockReturnValueOnce(
      createChain([
        activeAdminSubject({
          tenantId: 9,
          tenantStatus: 'enabled',
          tenantExpireAt: new Date(Date.now() - 1000),
        }),
      ]),
    );
    await expect(refreshAccessToken(token)).rejects.toMatchObject({ status: 403, message: '租户已被禁用或过期' });
  });
});
