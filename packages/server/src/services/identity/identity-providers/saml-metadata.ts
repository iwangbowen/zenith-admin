/** SAML Metadata 导入导出、证书拆分与 ACS 地址（纯函数，供企业 SSO 与连接测试共用）。 */
import crypto from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { HTTPException } from 'hono/http-exception';
import { escapeHtml, isHttpUrl, trimTrailingSlash } from '@zenith/shared/core';
import { config } from '../../../config';
import type { tenantIdentityProviders } from '../../../db/schema';

type ProviderRow = typeof tenantIdentityProviders.$inferSelect;

const MAX_METADATA_LENGTH = 200_000;
const SAML_HTTP_REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const SAML_HTTP_POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

export function samlAcsUrl(): string {
  return `${trimTrailingSlash(config.oauth.samlAcsBaseUrl)}/api/auth/enterprise/saml/acs`;
}

/** 从证书文本中提取全部 PEM 证书（支持轮换期同时保存旧/新多张证书） */
export function splitSamlCertificates(value: string | null | undefined): string[] {
  if (!value?.trim()) return [];
  const matches = value.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  const certs = matches.map((item) => item.trim()).filter(Boolean);
  if (certs.length > 0) return Array.from(new Set(certs));
  const raw = value.trim();
  return raw ? [raw] : [];
}

function escapeXml(value: string): string {
  return escapeHtml(value);
}

export interface ParsedSamlIdpMetadata {
  issuer: string;
  ssoUrl: string;
  certificates: string[];
}

function elementChildren(node: Node): Element[] {
  const result: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(child as Element);
  }
  return result;
}

function localNameOf(element: Element): string {
  return element.localName || element.nodeName.split(':').pop() || element.nodeName;
}

function findAllElements(root: Element, localName: string): Element[] {
  const result: Element[] = [];
  const visit = (element: Element) => {
    if (localNameOf(element) === localName) result.push(element);
    for (const child of elementChildren(element)) visit(child);
  };
  visit(root);
  return result;
}

function textOf(element: Element | null): string {
  return element?.textContent?.trim() ?? '';
}

function toCertificatePem(base64: string): string {
  const normalized = base64.replace(/\s+/g, '');
  if (!normalized) return '';
  const lines = normalized.match(/.{1,64}/g) ?? [normalized];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

/** 解析 IdP SAML Metadata XML，提取 Issuer、SSO 地址与全部签名证书 */
export function parseSamlIdpMetadata(xml: string): ParsedSamlIdpMetadata {
  const source = xml.trim();
  if (!source) throw new HTTPException(400, { message: 'SAML Metadata XML 不能为空' });
  if (source.length > MAX_METADATA_LENGTH) {
    throw new HTTPException(400, { message: 'SAML Metadata XML 不能超过 200KB' });
  }
  if (/<!DOCTYPE/i.test(source)) {
    throw new HTTPException(400, { message: '不支持包含 DOCTYPE 的 SAML Metadata' });
  }
  let parseError = '';
  let doc: Document;
  try {
    const parser = new DOMParser({
      errorHandler: {
        warning: () => undefined,
        error: (message: unknown) => {
          parseError ||= String(message);
        },
        fatalError: (message: unknown) => {
          parseError ||= String(message);
        },
      },
    });
    doc = parser.parseFromString(source, 'text/xml');
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : 'XML 格式无效';
    throw new HTTPException(400, { message: `SAML Metadata 解析失败：${message}` });
  }
  const root = doc?.documentElement;
  if (!root) throw new HTTPException(400, { message: 'SAML Metadata 解析失败：XML 格式无效' });
  if (parseError) throw new HTTPException(400, { message: `SAML Metadata 解析失败：${parseError}` });

  const descriptors = findAllElements(root, 'EntityDescriptor');
  let entityDescriptor: Element | null = null;
  let idpDescriptor: Element | null = null;
  for (const candidate of descriptors) {
    const idp = findAllElements(candidate, 'IDPSSODescriptor')[0];
    if (idp) {
      entityDescriptor = candidate;
      idpDescriptor = idp;
      break;
    }
  }
  if (!entityDescriptor || !idpDescriptor) {
    if (localNameOf(root) === 'IDPSSODescriptor') {
      entityDescriptor = root;
      idpDescriptor = root;
    } else {
      throw new HTTPException(400, { message: 'SAML Metadata 缺少 IDPSSODescriptor' });
    }
  }

  const issuer =
    entityDescriptor.getAttribute('entityID')?.trim() || textOf(findAllElements(entityDescriptor, 'Issuer')[0] ?? null);
  if (!issuer) throw new HTTPException(400, { message: 'SAML Metadata 缺少 entityID / Issuer' });
  if (issuer.length > 512) throw new HTTPException(400, { message: 'SAML Metadata entityID 过长' });

  const ssoServices = findAllElements(idpDescriptor, 'SingleSignOnService');
  const preferred =
    ssoServices.find((item) => item.getAttribute('Binding')?.trim() === SAML_HTTP_REDIRECT_BINDING) ??
    ssoServices.find((item) => item.getAttribute('Binding')?.trim() === SAML_HTTP_POST_BINDING) ??
    ssoServices[0];
  const ssoUrl = preferred?.getAttribute('Location')?.trim() ?? '';
  if (!ssoUrl || ssoUrl.length > 512 || !isHttpUrl(ssoUrl)) {
    throw new HTTPException(400, { message: 'SAML Metadata 缺少合法的 SingleSignOnService Location' });
  }

  const keyDescriptors = findAllElements(idpDescriptor, 'KeyDescriptor');
  const signingDescriptors = keyDescriptors.filter((item) => {
    const use = item.getAttribute('use')?.trim();
    return !use || use === 'signing';
  });
  const effectiveDescriptors = signingDescriptors.length > 0 ? signingDescriptors : keyDescriptors;
  const certificates: string[] = [];
  for (const descriptor of effectiveDescriptors) {
    for (const certElement of findAllElements(descriptor, 'X509Certificate')) {
      const pem = toCertificatePem(textOf(certElement));
      if (!pem) continue;
      try {
        new crypto.X509Certificate(pem);
      } catch {
        throw new HTTPException(400, { message: 'SAML Metadata 中的 X509 证书格式无效' });
      }
      if (!certificates.includes(pem)) certificates.push(pem);
    }
  }
  if (certificates.length === 0) {
    throw new HTTPException(400, { message: 'SAML Metadata 缺少签名证书（X509Certificate）' });
  }
  return { issuer, ssoUrl, certificates };
}

/** 生成 SP Metadata XML，供 IdP 侧登记 Zenith 为服务提供方 */
export function buildSamlSpMetadata(provider: Pick<ProviderRow, 'samlEntityId'>): {
  entityId: string;
  acsUrl: string;
  metadataXml: string;
} {
  const entityId = provider.samlEntityId?.trim();
  if (!entityId) throw new HTTPException(400, { message: 'SAML SP Entity ID 未配置' });
  const acsUrl = samlAcsUrl();
  const metadataXml = `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${escapeXml(entityId)}">
  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</md:NameIDFormat>
    <md:AssertionConsumerService Binding="${SAML_HTTP_POST_BINDING}" Location="${escapeXml(acsUrl)}" index="0" isDefault="true"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>
`;
  return { entityId, acsUrl, metadataXml };
}
