import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  values: vi.fn(async (_payload: Record<string, unknown>) => undefined),
}));

vi.mock('../../db', () => {
  const db = { insert: vi.fn(() => ({ values: mocks.values })) };
  return { db };
});
vi.mock('../../lib/ip-location', () => ({ lookupIpLocation: vi.fn(() => '本地地址') }));
vi.mock('../../lib/logger', () => ({ default: { warn: vi.fn() } }));

import { recordLoginLog } from './login-log.service';

beforeEach(() => {
  mocks.values.mockClear();
});

describe('recordLoginLog（结构化登录审计字段）', () => {
  it('写入登录协议、身份源快照、外部主体与 IdP 会话索引', async () => {
    await recordLoginLog({
      username: 'alice',
      status: 'success',
      message: '企业身份源 Okta 登录成功',
      ip: '127.0.0.1',
      ua: 'jest',
      authProtocol: 'oidc',
      identityProviderId: 12,
      identityProviderName: 'Okta',
      externalSubject: 'mock|alice-001',
      idpSessionIndex: 'sid-1',
    });
    const payload = mocks.values.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      username: 'alice',
      authProtocol: 'oidc',
      identityProviderId: 12,
      identityProviderName: 'Okta',
      externalSubject: 'mock|alice-001',
      idpSessionIndex: 'sid-1',
    });
  });

  it('非 SSO 登录未提供审计字段时落 null，并截断超长字段', async () => {
    await recordLoginLog({
      username: 'bob',
      status: 'success',
      message: '登录成功',
      ip: '127.0.0.1',
      ua: 'jest',
      authProtocol: 'password',
      identityProviderName: 'x'.repeat(150),
      externalSubject: 'y'.repeat(300),
    });
    const payload = mocks.values.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      authProtocol: 'password',
      identityProviderId: null,
      idpSessionIndex: null,
    });
    expect((payload?.identityProviderName as string).length).toBe(100);
    expect((payload?.externalSubject as string).length).toBe(256);
  });
});
