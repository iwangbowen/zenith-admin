import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantIdentityProviderRow } from '../../db/schema';

const mocks = vi.hoisted(() => ({
  clientCtor: vi.fn(),
  startTLS: vi.fn(),
}));

vi.mock('ldapts', () => ({
  Client: class {
    constructor(options: unknown) {
      mocks.clientCtor(options);
    }
    startTLS(options: unknown) {
      return mocks.startTLS(options);
    }
  },
  InvalidCredentialsError: class extends Error {},
}));

import { isLdapsUrl, prepareDirectoryClient } from './identity-providers/directory';

function directoryProvider(overrides: Partial<TenantIdentityProviderRow> = {}): TenantIdentityProviderRow {
  return {
    id: 1,
    type: 'ldap',
    ldapUrl: 'ldap://127.0.0.1:389',
    ldapBaseDn: 'dc=example,dc=com',
    ldapTimeoutMs: 5000,
    ldapStartTls: false,
    ldapSkipTlsVerify: false,
    ...overrides,
  } as TenantIdentityProviderRow;
}

beforeEach(() => {
  mocks.clientCtor.mockReset();
  mocks.startTLS.mockReset().mockResolvedValue(undefined);
});

describe('LDAP 连接 TLS 行为', () => {
  it('识别 ldaps:// 协议', () => {
    expect(isLdapsUrl('ldaps://ldap.example.com:636')).toBe(true);
    expect(isLdapsUrl('ldap://ldap.example.com:389')).toBe(false);
    expect(isLdapsUrl('not a url')).toBe(false);
  });

  it('明文 ldap:// 不传 tlsOptions，也不升级 StartTLS', async () => {
    await prepareDirectoryClient(directoryProvider());
    const options = mocks.clientCtor.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options).not.toHaveProperty('tlsOptions');
    expect(mocks.startTLS).not.toHaveBeenCalled();
  });

  it('ldap:// + StartTLS 才升级，并按 skipTlsVerify 决定证书校验', async () => {
    await prepareDirectoryClient(directoryProvider({ ldapStartTls: true }));
    expect(mocks.clientCtor.mock.calls[0]?.[0]).not.toHaveProperty('tlsOptions');
    expect(mocks.startTLS).toHaveBeenCalledWith({ rejectUnauthorized: true });

    mocks.clientCtor.mockReset();
    mocks.startTLS.mockReset().mockResolvedValue(undefined);
    await prepareDirectoryClient(directoryProvider({ ldapStartTls: true, ldapSkipTlsVerify: true }));
    expect(mocks.startTLS).toHaveBeenCalledWith({ rejectUnauthorized: false });
  });

  it('ldaps:// 直接传 tlsOptions，不重复 StartTLS', async () => {
    await prepareDirectoryClient(
      directoryProvider({ ldapUrl: 'ldaps://ldap.example.com:636', ldapSkipTlsVerify: true, ldapStartTls: true }),
    );
    expect(mocks.clientCtor.mock.calls[0]?.[0]).toHaveProperty('tlsOptions', { rejectUnauthorized: false });
    expect(mocks.startTLS).not.toHaveBeenCalled();
  });
});
