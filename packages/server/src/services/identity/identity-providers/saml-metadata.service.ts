/** SAML Metadata 管理服务：导出 SP Metadata、从 XML / URL 导入 IdP Metadata 并更新身份源配置。 */
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { isHttpUrl } from '@zenith/shared/core';
import type { ImportSamlMetadataInput, SamlSpMetadata } from '@zenith/shared/identity';
import { db } from '../../../db';
import { tenantIdentityProviders } from '../../../db/schema';
import { requireRow } from '../../../lib/db-assert';
import { httpGet } from '../../../lib/http-client';
import { tenantScope } from '../../../lib/tenant';
import { getIdentityProvider, getManageableProvider } from './crud';
import { buildSamlSpMetadata, parseSamlIdpMetadata } from './saml-metadata';

const MAX_METADATA_LENGTH = 200_000;

function getMetadataError(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export async function exportIdentityProviderSamlMetadata(id: number): Promise<SamlSpMetadata> {
  const provider = await getManageableProvider(id);
  if (provider.type !== 'saml') {
    throw new HTTPException(400, { message: '仅 SAML 身份源支持导出 SP Metadata' });
  }
  return buildSamlSpMetadata(provider);
}

export async function importIdentityProviderSamlMetadata(id: number, input: ImportSamlMetadataInput) {
  const provider = await getManageableProvider(id);
  if (provider.type !== 'saml') {
    throw new HTTPException(400, { message: '仅 SAML 身份源支持导入 IdP Metadata' });
  }
  let metadataXml = input.metadataXml?.trim() ?? '';
  if (!metadataXml) {
    const metadataUrl = input.metadataUrl?.trim() ?? '';
    if (!isHttpUrl(metadataUrl)) {
      throw new HTTPException(400, { message: 'Metadata URL 必须是有效的 http(s) 地址' });
    }
    let response: Awaited<ReturnType<typeof httpGet>>;
    try {
      response = await httpGet(metadataUrl, {
        headers: { accept: 'application/samlmetadata+xml, application/xml, text/xml, */*' },
        timeout: 10_000,
        retries: 1,
      });
    } catch (err) {
      throw new HTTPException(400, { message: `SAML Metadata 获取失败：${getMetadataError(err, '网络错误')}` });
    }
    if (!response.ok) {
      throw new HTTPException(400, { message: `SAML Metadata 获取失败（HTTP ${response.status}）` });
    }
    metadataXml = await response.text();
    if (metadataXml.length > MAX_METADATA_LENGTH) {
      throw new HTTPException(400, { message: 'Metadata 内容不能超过 200KB' });
    }
  }

  const parsed = parseSamlIdpMetadata(metadataXml);
  const [updated] = await db
    .update(tenantIdentityProviders)
    .set({
      issuer: parsed.issuer,
      samlSsoUrl: parsed.ssoUrl,
      samlCertificate: parsed.certificates.join('\n'),
    })
    .where(and(eq(tenantIdentityProviders.id, id), tenantScope(tenantIdentityProviders)))
    .returning();
  requireRow(updated, '身份源不存在');
  return getIdentityProvider(id);
}
