import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { HTTPException } from 'hono/http-exception';

vi.mock('../../lib/http-client', () => ({
  httpGet: vi.fn(),
  httpPost: vi.fn(),
  HttpClientError: class extends Error {},
}));

import { httpGet } from '../../lib/http-client';
import type { tenantIdentityProviders } from '../../db/schema';
import {
  clearOidcJwksCache,
  createOidcAuthUrl,
  createOidcCodeChallenge,
  testOidcConnection,
  verifyOidcIdToken,
} from './identity-providers/oidc';

type ProviderRow = typeof tenantIdentityProviders.$inferSelect;

const ISSUER = 'https://idp.example.com';
const CLIENT_ID = 'client-1';
const JWKS_URI = 'https://idp.example.com/.well-known/jwks.json';
let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;

function provider(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    id: 1,
    type: 'oidc',
    issuer: ISSUER,
    authorizationEndpoint: 'https://idp.example.com/authorize',
    tokenEndpoint: 'https://idp.example.com/token',
    userinfoEndpoint: 'https://idp.example.com/userinfo',
    jwksUri: JWKS_URI,
    clientId: CLIENT_ID,
    clientSecret: 'secret',
    scopes: 'openid profile email',
    ...overrides,
  } as ProviderRow;
}

function mockJwks() {
  vi.mocked(httpGet).mockResolvedValue({
    ok: true,
    status: 200,
    url: JWKS_URI,
    json: async () => ({ keys: [publicJwk] }),
  } as never);
}

async function signIdToken(
  options: {
    nonce?: string;
    issuer?: string;
    audience?: string;
    subject?: string;
    expiresAt?: number;
  } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ nonce: options.nonce ?? 'nonce-1' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? CLIENT_ID)
    .setSubject(options.subject ?? 'sub-1')
    .setIssuedAt(now)
    .setExpirationTime(options.expiresAt ?? now + 3600)
    .sign(privateKey);
}

async function expectHttpError(fn: () => Promise<unknown>, status: number) {
  try {
    await fn();
    expect.unreachable('should have thrown');
  } catch (err) {
    expect(err).toBeInstanceOf(HTTPException);
    expect((err as HTTPException).status).toBe(status);
  }
}

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
});

beforeEach(() => {
  vi.resetAllMocks();
  clearOidcJwksCache();
});

describe('createOidcAuthUrl（PKCE + nonce）', () => {
  it('授权地址携带 PKCE S256 与 nonce', () => {
    const url = new URL(
      createOidcAuthUrl(provider(), { state: 'state-1', nonce: 'nonce-1', codeVerifier: 'verifier-1' }),
    );
    expect(url.origin + url.pathname).toBe('https://idp.example.com/authorize');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('nonce')).toBe('nonce-1');
    expect(url.searchParams.get('code_challenge')).toBe(createOidcCodeChallenge('verifier-1'));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/enterprise\/callback$/);
  });

  it('缺少授权端点或 Client ID 时拒绝', () => {
    expect(() =>
      createOidcAuthUrl(provider({ authorizationEndpoint: null }), {
        state: 's',
        nonce: 'n',
        codeVerifier: 'v',
      }),
    ).toThrow(HTTPException);
  });
});

describe('verifyOidcIdToken', () => {
  it('签名、iss、aud、exp、nonce 全部通过时返回 payload，并缓存 JWKS', async () => {
    mockJwks();
    const idToken = await signIdToken({ nonce: 'nonce-1' });

    const first = await verifyOidcIdToken(provider(), { id_token: idToken }, { nonce: 'nonce-1' });
    const second = await verifyOidcIdToken(provider(), { id_token: idToken }, { nonce: 'nonce-1' });

    expect(first?.sub).toBe('sub-1');
    expect(second?.nonce).toBe('nonce-1');
    expect(httpGet).toHaveBeenCalledTimes(1);
  });

  it('nonce 不匹配拒绝', async () => {
    mockJwks();
    const idToken = await signIdToken({ nonce: 'other' });
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: idToken }, { nonce: 'nonce-1' }), 400);
  });

  it('issuer / audience / 过期 / 签名的 token 均拒绝', async () => {
    mockJwks();
    const wrongIssuer = await signIdToken({ issuer: 'https://evil.example.com' });
    const wrongAudience = await signIdToken({ audience: 'other-client' });
    const expired = await signIdToken({ expiresAt: Math.floor(Date.now() / 1000) - 3600 });
    const valid = await signIdToken();
    const tampered = `${valid.slice(0, -2)}xx`;

    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: wrongIssuer }, { nonce: 'nonce-1' }), 400);
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: wrongAudience }, { nonce: 'nonce-1' }), 400);
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: expired }, { nonce: 'nonce-1' }), 400);
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: tampered }, { nonce: 'nonce-1' }), 400);
  });

  it('scope 含 openid 却缺少 id_token 时拒绝；未含 openid 时返回 null', async () => {
    await expectHttpError(() => verifyOidcIdToken(provider(), { access_token: 'at' }, { nonce: 'nonce-1' }), 400);
    expect(
      await verifyOidcIdToken(provider({ scopes: 'profile email' }), { access_token: 'at' }, { nonce: 'n' }),
    ).toBeNull();
  });

  it('连接测试：缺少必填项返回失败，JWKS 可用时返回成功并强制刷新', async () => {
    expect(await testOidcConnection(provider({ jwksUri: null }))).toMatchObject({ ok: false });
    mockJwks();
    const ok = await testOidcConnection(provider());
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain('JWKS 可用');
    expect(httpGet).toHaveBeenCalledTimes(1);

    vi.mocked(httpGet).mockResolvedValue({ ok: false, status: 502, url: JWKS_URI, json: async () => ({}) } as never);
    const failed = await testOidcConnection(provider());
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain('连接失败');
  });

  it('缺少 issuer / jwksUri / nonce 或 JWKS 不可用时拒绝', async () => {
    const idToken = await signIdToken();
    await expectHttpError(
      () => verifyOidcIdToken(provider({ issuer: null }), { id_token: idToken }, { nonce: 'nonce-1' }),
      400,
    );
    await expectHttpError(
      () => verifyOidcIdToken(provider({ jwksUri: null }), { id_token: idToken }, { nonce: 'nonce-1' }),
      400,
    );
    mockJwks();
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: idToken }, {}), 400);

    clearOidcJwksCache();
    vi.mocked(httpGet).mockResolvedValue({ ok: false, status: 503, url: JWKS_URI, json: async () => ({}) } as never);
    await expectHttpError(() => verifyOidcIdToken(provider(), { id_token: idToken }, { nonce: 'nonce-1' }), 400);
  });
});
