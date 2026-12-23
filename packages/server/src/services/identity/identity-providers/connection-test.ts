/** 企业身份源连接测试（LDAP/AD 目录、OIDC JWKS、SAML 配置与证书校验）。 */
import crypto from 'node:crypto';
import type { IdentityProviderConnectionTestResult } from '@zenith/shared/identity';
import { formatDateTime } from '../../../lib/datetime';
import { getManageableUsableProvider } from './discovery';
import { mapDirectoryProfile, searchDirectoryEntries } from './directory';
import { testOidcConnection } from './oidc';
import { splitSamlCertificates } from './saml-metadata';

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function testSamlConnection(provider: {
  issuer: string | null;
  samlSsoUrl: string | null;
  samlEntityId: string | null;
  samlCertificate: string | null;
}): { ok: boolean; message: string } {
  const missing: string[] = [];
  if (!provider.issuer?.trim()) missing.push('IdP Issuer');
  if (!provider.samlSsoUrl?.trim()) missing.push('SSO URL');
  if (!provider.samlEntityId?.trim()) missing.push('SP Entity ID');
  if (!provider.samlCertificate?.trim()) missing.push('签名证书');
  if (missing.length > 0) return { ok: false, message: `SAML 配置缺少：${missing.join('、')}` };
  const certificates = splitSamlCertificates(provider.samlCertificate);
  try {
    let earliest: Date | null = null;
    for (const pem of certificates) {
      const cert = new crypto.X509Certificate(pem.trim());
      const validTo = new Date(cert.validTo);
      if (Number.isNaN(validTo.getTime())) return { ok: false, message: 'SAML 证书有效期无法解析' };
      if (validTo.getTime() <= Date.now()) {
        return { ok: false, message: `SAML 证书已过期（有效期至 ${formatDateTime(validTo)}）` };
      }
      if (!earliest || validTo.getTime() < earliest.getTime()) earliest = validTo;
    }
    const suffix = certificates.length > 1 ? `${certificates.length} 张证书有效，最早` : '证书';
    return {
      ok: true,
      message: `配置校验通过：${suffix}有效期至 ${formatDateTime(earliest!)}`,
    };
  } catch (err) {
    return { ok: false, message: `SAML 证书格式无效：${getErrorMessage(err, '无法解析')}` };
  }
}

export async function testIdentityProviderConnection(id: number): Promise<IdentityProviderConnectionTestResult> {
  const provider = await getManageableUsableProvider(id);
  if (provider.type === 'oidc') {
    const result = await testOidcConnection(provider);
    return { ...result, sampleUsers: [] };
  }
  if (provider.type === 'saml') {
    const result = testSamlConnection(provider);
    return { ...result, sampleUsers: [] };
  }
  try {
    const entries = await searchDirectoryEntries(provider, { mode: 'sync', limit: 3 });
    return {
      ok: true,
      message: '连接成功',
      sampleUsers: entries.map((entry) => mapDirectoryProfile(provider, entry).user),
    };
  } catch (err) {
    return {
      ok: false,
      message: `连接失败：${getErrorMessage(err, '未知错误')}`,
      sampleUsers: [],
    };
  }
}
