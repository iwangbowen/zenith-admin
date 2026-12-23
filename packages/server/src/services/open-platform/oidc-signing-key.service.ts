/**
 * OIDC / SAML 共用签名密钥服务。
 * RSA 私钥经 FIELD_ENCRYPTION_KEY 加密落库；公钥发布为 JWKS，X.509 证书发布到 SAML IdP Metadata。
 */
import crypto from 'node:crypto';
import { and, asc, eq, gt, isNull, or } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { importPKCS8, SignJWT, jwtVerify, createLocalJWKSet, type JWTPayload, type JSONWebKeySet } from 'jose';
import { config } from '../../config';
import { db } from '../../db';
import { oidcSigningKeys, type OidcSigningKeyRow } from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { formatDateTime } from '../../lib/datetime';
import { decryptField, encryptField } from '../../lib/encryption';
import { createSelfSignedCertificateFromPem } from '../../lib/x509-self-signed';
import type { OidcSigningKey } from '@zenith/shared/open-platform';

const SIGNING_ALG = 'RS256';
const SIGNING_KEY_MODULUS_LENGTH = 2048;

interface GeneratedKeyMaterial {
  kid: string;
  alg: string;
  publicJwk: Record<string, unknown>;
  certificatePem: string;
  privateKeyEncrypted: string;
}

const keyObjectCache = new Map<string, crypto.KeyObject>();

function mapSigningKey(row: OidcSigningKeyRow): OidcSigningKey {
  return {
    kid: row.kid,
    alg: row.alg,
    status: row.status,
    publishedUntil: row.publishedUntil ? formatDateTime(row.publishedUntil) : null,
    createdAt: formatDateTime(row.createdAt),
  };
}

async function generateKeyMaterial(): Promise<GeneratedKeyMaterial> {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: SIGNING_KEY_MODULUS_LENGTH,
  });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const { certificatePem } = createSelfSignedCertificateFromPem(privateKeyPem, 'Zenith SSO');
  const kid = crypto.randomUUID();
  const rawJwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const publicJwk: Record<string, unknown> = {
    ...rawJwk,
    kid,
    alg: SIGNING_ALG,
    use: 'sig',
    key_ops: ['verify'],
  };
  const privateKeyEncrypted = encryptField(privateKeyPem);
  if (!privateKeyEncrypted) throw new Error('无法加密 OIDC 签名私钥');
  return { kid, alg: SIGNING_ALG, publicJwk, certificatePem, privateKeyEncrypted };
}

async function loadPrivateKey(row: OidcSigningKeyRow): Promise<crypto.KeyObject> {
  const cached = keyObjectCache.get(row.kid);
  if (cached) return cached;
  const pem = decryptField(row.privateKeyEncrypted);
  if (!pem) throw new HTTPException(500, { message: 'OIDC 签名私钥解密失败' });
  const key = crypto.createPrivateKey(pem);
  keyObjectCache.set(row.kid, key);
  return key;
}

/** 确保至少存在一把 active 签名密钥；并发启动时由部分唯一索引兜底。 */
export async function ensureActiveSigningKey(): Promise<OidcSigningKeyRow> {
  const [existing] = await db.select().from(oidcSigningKeys).where(eq(oidcSigningKeys.status, 'active')).limit(1);
  if (existing) return existing;

  const generated = await generateKeyMaterial();
  try {
    const [created] = await db
      .insert(oidcSigningKeys)
      .values({
        kid: generated.kid,
        alg: generated.alg,
        publicJwk: generated.publicJwk,
        certificatePem: generated.certificatePem,
        privateKeyEncrypted: generated.privateKeyEncrypted,
        status: 'active',
      })
      .returning();
    requireRow(created, '无法创建 OIDC 签名密钥');
    return created;
  } catch {
    const [raced] = await db.select().from(oidcSigningKeys).where(eq(oidcSigningKeys.status, 'active')).limit(1);
    if (raced) return raced;
    throw new HTTPException(500, { message: '无法创建 OIDC 签名密钥' });
  }
}

export async function listSigningKeys(): Promise<OidcSigningKey[]> {
  const rows = await db.select().from(oidcSigningKeys).orderBy(asc(oidcSigningKeys.createdAt), asc(oidcSigningKeys.id));
  return rows.map(mapSigningKey);
}

export async function rotateSigningKey(): Promise<OidcSigningKey[]> {
  const generated = await generateKeyMaterial();
  const publishMs = config.oidc.keyPublishDays * 24 * 60 * 60 * 1000;
  await db.transaction(async (tx) => {
    await tx
      .update(oidcSigningKeys)
      .set({ status: 'verifying', publishedUntil: new Date(Date.now() + publishMs) })
      .where(eq(oidcSigningKeys.status, 'active'));
    await tx.insert(oidcSigningKeys).values({
      kid: generated.kid,
      alg: generated.alg,
      publicJwk: generated.publicJwk,
      certificatePem: generated.certificatePem,
      privateKeyEncrypted: generated.privateKeyEncrypted,
      status: 'active',
    });
  });
  return listSigningKeys();
}

/** 返回当前对客户端发布的 JWKS（active + 未过期的 verifying） */
export async function getJwks(): Promise<{ keys: Record<string, unknown>[] }> {
  await ensureActiveSigningKey();
  const now = new Date();
  const rows = await db
    .select()
    .from(oidcSigningKeys)
    .where(
      or(
        eq(oidcSigningKeys.status, 'active'),
        and(
          eq(oidcSigningKeys.status, 'verifying'),
          or(isNull(oidcSigningKeys.publishedUntil), gt(oidcSigningKeys.publishedUntil, now)),
        ),
      ),
    );
  return {
    keys: rows.map((row) => ({
      ...row.publicJwk,
      kid: row.kid,
      alg: row.alg,
      use: 'sig',
    })),
  };
}

/** 返回全部可用于验签的公钥 JWK（含过渡期密钥） */
export async function getVerificationKeys(): Promise<Record<string, unknown>[]> {
  await ensureActiveSigningKey();
  const rows = await db
    .select()
    .from(oidcSigningKeys)
    .where(or(eq(oidcSigningKeys.status, 'active'), eq(oidcSigningKeys.status, 'verifying')));
  return rows.map((row) => ({ ...row.publicJwk, kid: row.kid, alg: row.alg, use: 'sig' }));
}

export async function signJwt(payload: JWTPayload): Promise<string> {
  const active = await ensureActiveSigningKey();
  const pem = decryptField(active.privateKeyEncrypted);
  if (!pem) throw new HTTPException(500, { message: 'OIDC 签名私钥解密失败' });
  const key = await importPKCS8(pem, SIGNING_ALG);
  return new SignJWT(payload).setProtectedHeader({ alg: SIGNING_ALG, kid: active.kid, typ: 'JWT' }).sign(key);
}

export async function verifyJwt(token: string, options: { issuer?: string } = {}): Promise<JWTPayload> {
  const keys = await getVerificationKeys();
  const jwks = createLocalJWKSet({ keys } as JSONWebKeySet);
  const { payload } = await jwtVerify(token, jwks, { issuer: options.issuer ?? config.oidc.issuer });
  return payload;
}

/** 当前签名材料（SAML IdP 签名断言 / Metadata 使用，不对外暴露） */
export async function getActiveSigningMaterial(): Promise<{
  kid: string;
  privateKey: crypto.KeyObject;
  certificatePem: string;
  certificates: string[];
}> {
  const active = await ensureActiveSigningKey();
  const privateKey = await loadPrivateKey(active);
  const now = new Date();
  const rows = await db
    .select({ certificatePem: oidcSigningKeys.certificatePem })
    .from(oidcSigningKeys)
    .where(
      or(
        eq(oidcSigningKeys.status, 'active'),
        and(
          eq(oidcSigningKeys.status, 'verifying'),
          or(isNull(oidcSigningKeys.publishedUntil), gt(oidcSigningKeys.publishedUntil, now)),
        ),
      ),
    );
  const orderedCertificates = [
    active.certificatePem,
    ...rows.map((row) => row.certificatePem).filter((cert) => cert !== active.certificatePem),
  ];
  return {
    kid: active.kid,
    privateKey,
    certificatePem: active.certificatePem,
    certificates: orderedCertificates,
  };
}
