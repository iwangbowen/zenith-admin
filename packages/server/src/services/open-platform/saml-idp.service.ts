/**
 * SAML 2.0 IdP 服务：SP 管理、IdP Metadata、SSO 请求处理、断言签名与 SLO。
 */
import crypto from 'node:crypto';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { and, desc, eq } from 'drizzle-orm';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import { escapeHtml, isHttpUrl } from '@zenith/shared/core';
import {
  SAML_DEFAULT_ATTRIBUTE_MAPPING,
  samlIdpContract,
  samlServiceProviderSchema,
  type CreateSamlServiceProviderInput,
  type ImportSamlSpMetadataInput,
  type SamlNameIdFormat,
  type SamlServiceProvider,
  type UpdateSamlServiceProviderInput,
} from '@zenith/shared/open-platform';
import { config } from '../../config';
import { db } from '../../db';
import { samlServiceProviders, type SamlServiceProviderRow } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { requireRow } from '../../lib/db-assert';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { entityMapper } from '../../lib/entity-map';
import { buildListResult } from '../../lib/list-query';
import redis from '../../lib/redis';
import { getSession } from '../../lib/session-manager';
import { checkSubjectLiveness, loadSubjectRow } from '../../lib/subject-liveness';
import { exactTenantCondition, getCreateTenantId, tenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { buildOidcClaims } from './oidc-claims.service';
import { getActiveSigningMaterial } from './oidc-signing-key.service';

const mapSamlServiceProvider = entityMapper(samlServiceProviderSchema);
const TICKET_TTL_SECONDS = 300;
const SAML_NAME_ID_URNS: Record<SamlNameIdFormat, string> = {
  emailAddress: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  persistent: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  transient: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
};
const SAML_STATUS_SUCCESS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const SAML_BEARER_CONFIRMATION = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const XMLDSIG_RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const XMLDSIG_EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const XMLDSIG_SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';

function idpEntityId(): string {
  return `${config.publicBaseUrl}/api/saml/idp`;
}

function idpSsoUrl(): string {
  return `${idpEntityId()}/sso`;
}

function idpSloUrl(): string {
  return `${idpEntityId()}/slo`;
}

function frontendUrl(pathname: string, params: Record<string, string>): string {
  const url = new URL(pathname, `${config.frontendBaseUrl}/`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function certificateBase64(pem: string): string {
  return pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
}

function randomId(): string {
  return `_${crypto.randomBytes(16).toString('hex')}`;
}

function iso(date: Date): string {
  return date.toISOString();
}

function parseXmlRoot(xml: string): Element {
  const source = xml.trim();
  if (!source) throw new HTTPException(400, { message: 'SAML 请求为空' });
  if (/<!DOCTYPE/i.test(source)) throw new HTTPException(400, { message: '不支持包含 DOCTYPE 的 SAML 请求' });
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
    throw new HTTPException(400, {
      message: `SAML 请求解析失败：${err instanceof Error ? err.message : 'XML 格式无效'}`,
    });
  }
  const root = doc?.documentElement;
  if (!root || parseError) {
    throw new HTTPException(400, { message: `SAML 请求解析失败：${parseError || 'XML 格式无效'}` });
  }
  return root;
}

function localNameOf(element: Element): string {
  return element.localName || element.nodeName.split(':').pop() || element.nodeName;
}

function childElements(node: Node): Element[] {
  const out: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) out.push(child as Element);
  }
  return out;
}

function findElements(root: Element, localName: string): Element[] {
  const out: Element[] = [];
  const visit = (element: Element) => {
    if (localNameOf(element) === localName) out.push(element);
    for (const child of childElements(element)) visit(child);
  };
  visit(root);
  return out;
}

function textOf(element: Element | null): string {
  return element?.textContent?.trim() ?? '';
}

function decodeSamlRequest(raw: string, redirectBinding: boolean): string {
  let buf: Buffer;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch {
    throw new HTTPException(400, { message: 'SAMLRequest 不是合法的 Base64' });
  }
  if (buf.length === 0) throw new HTTPException(400, { message: 'SAMLRequest 为空' });
  if (!redirectBinding) return buf.toString('utf8');
  try {
    return inflateRawSync(buf).toString('utf8');
  } catch {
    try {
      return inflateSync(buf).toString('utf8');
    } catch {
      return buf.toString('utf8');
    }
  }
}

function parseIssueInstant(value: string): Date {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw new HTTPException(400, { message: 'SAML 请求 IssueInstant 无效' });
  if (Math.abs(Date.now() - date.getTime()) > 15 * 60_000) {
    throw new HTTPException(400, { message: 'SAML 请求已过期或时间偏差过大' });
  }
  return date;
}

interface ParsedAuthnRequest {
  id: string;
  issuer: string;
  acsUrl: string | null;
  destination: string | null;
}

function parseAuthnRequestXml(xml: string): ParsedAuthnRequest {
  const root = parseXmlRoot(xml);
  if (localNameOf(root) !== 'AuthnRequest') throw new HTTPException(400, { message: '不是 SAML AuthnRequest' });
  const id = root.getAttribute('ID')?.trim() ?? '';
  if (!id || id.length > 256) throw new HTTPException(400, { message: 'AuthnRequest 缺少有效 ID' });
  parseIssueInstant(root.getAttribute('IssueInstant') ?? '');
  const issuer = textOf(findElements(root, 'Issuer')[0] ?? null);
  if (!issuer) throw new HTTPException(400, { message: 'AuthnRequest 缺少 Issuer' });
  const acsUrl = root.getAttribute('AssertionConsumerServiceURL')?.trim() || null;
  const destination = root.getAttribute('Destination')?.trim() || null;
  if (destination && destination !== idpSsoUrl()) {
    throw new HTTPException(400, { message: 'AuthnRequest Destination 不匹配' });
  }
  if (acsUrl && !isHttpUrl(acsUrl)) throw new HTTPException(400, { message: 'AuthnRequest ACS URL 无效' });
  return { id, issuer, acsUrl, destination };
}

interface ParsedLogoutRequest {
  id: string;
  issuer: string;
  nameId: string | null;
  sessionIndex: string | null;
}

function parseLogoutRequestXml(xml: string): ParsedLogoutRequest {
  const root = parseXmlRoot(xml);
  if (localNameOf(root) !== 'LogoutRequest') throw new HTTPException(400, { message: '不是 SAML LogoutRequest' });
  const id = root.getAttribute('ID')?.trim() ?? '';
  if (!id || id.length > 256) throw new HTTPException(400, { message: 'LogoutRequest 缺少有效 ID' });
  parseIssueInstant(root.getAttribute('IssueInstant') ?? '');
  const issuer = textOf(findElements(root, 'Issuer')[0] ?? null);
  if (!issuer) throw new HTTPException(400, { message: 'LogoutRequest 缺少 Issuer' });
  const nameIdElement = findElements(root, 'NameID')[0] ?? null;
  return {
    id,
    issuer,
    nameId: textOf(nameIdElement) || null,
    sessionIndex:
      root.getAttribute('SessionIndex')?.trim() || textOf(findElements(root, 'SessionIndex')[0] ?? null) || null,
  };
}

function ticketKey(ticket: string): string {
  return `${config.redis.keyPrefix}saml:ticket:${ticket}`;
}

interface SamlSsoTicket {
  kind: 'sso';
  spId: number;
  tenantId: number | null;
  requestId: string;
  acsUrl: string;
  relayState: string | null;
}

interface SamlSloTicket {
  kind: 'slo';
  spId: number;
  tenantId: number | null;
  requestId: string;
  relayState: string | null;
}

type SamlTicket = SamlSsoTicket | SamlSloTicket;

async function storeTicket(payload: SamlTicket): Promise<string> {
  const ticket = crypto.randomBytes(24).toString('hex');
  await redis.set(ticketKey(ticket), JSON.stringify(payload), 'EX', TICKET_TTL_SECONDS);
  return ticket;
}

async function consumeTicket(ticket: string): Promise<SamlTicket> {
  const raw = await redis.getdel(ticketKey(ticket));
  if (!raw) throw new HTTPException(400, { message: 'SAML 请求票据无效或已过期' });
  const payload = JSON.parse(raw) as SamlTicket;
  if (payload.tenantId !== null && !Number.isInteger(payload.tenantId)) {
    throw new HTTPException(400, { message: 'SAML 请求票据无效或已过期' });
  }
  return payload;
}

// ─── SP 管理 ────────────────────────────────────────────────────────────────

export async function listSamlServiceProviders(q: QueryOutputOf<typeof samlIdpContract.list>) {
  const user = currentUser();
  const where = buildWhere(
    tenantCondition(samlServiceProviders, user),
    keywordCondition(q.keyword, [samlServiceProviders.name, samlServiceProviders.code, samlServiceProviders.entityId]),
    q.status ? eq(samlServiceProviders.status, q.status) : undefined,
  );
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(samlServiceProviders, where),
    rows: () =>
      withPagination(
        db
          .select()
          .from(samlServiceProviders)
          .where(where)
          .orderBy(desc(samlServiceProviders.createdAt), desc(samlServiceProviders.id))
          .$dynamic(),
        q.page,
        q.pageSize,
      ),
    map: mapSamlServiceProvider,
  });
}

export async function getSamlServiceProvider(id: number): Promise<SamlServiceProvider> {
  const [row] = await db
    .select()
    .from(samlServiceProviders)
    .where(and(eq(samlServiceProviders.id, id), tenantCondition(samlServiceProviders, currentUser())))
    .limit(1);
  requireRow(row, 'SAML 服务提供方不存在');
  return mapSamlServiceProvider(row);
}

export async function createSamlServiceProvider(input: CreateSamlServiceProviderInput): Promise<SamlServiceProvider> {
  const user = currentUser();
  try {
    const [row] = await db
      .insert(samlServiceProviders)
      .values({
        name: input.name.trim(),
        code: input.code.trim(),
        entityId: input.entityId.trim(),
        acsUrls: input.acsUrls,
        sloUrl: input.sloUrl || null,
        nameIdFormat: input.nameIdFormat ?? 'emailAddress',
        attributeMapping: input.attributeMapping ?? SAML_DEFAULT_ATTRIBUTE_MAPPING,
        remark: input.remark ?? null,
        tenantId: getCreateTenantId(user),
      })
      .returning();
    requireRow(row, 'SAML 服务提供方创建失败');
    return mapSamlServiceProvider(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, 'SAML 服务提供方编码或 EntityID 已存在');
  }
}

export async function updateSamlServiceProvider(
  id: number,
  input: UpdateSamlServiceProviderInput,
): Promise<SamlServiceProvider> {
  const user = currentUser();
  try {
    const [row] = await db
      .update(samlServiceProviders)
      .set({
        name: input.name?.trim() ?? undefined,
        code: input.code?.trim() ?? undefined,
        entityId: input.entityId?.trim() ?? undefined,
        acsUrls: input.acsUrls,
        sloUrl: input.sloUrl === undefined ? undefined : input.sloUrl || null,
        nameIdFormat: input.nameIdFormat,
        attributeMapping: input.attributeMapping,
        remark: input.remark,
        status: input.status,
      })
      .where(and(eq(samlServiceProviders.id, id), tenantCondition(samlServiceProviders, user)))
      .returning();
    requireRow(row, 'SAML 服务提供方不存在');
    return mapSamlServiceProvider(row);
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    rethrowPgUniqueViolation(err, 'SAML 服务提供方编码或 EntityID 已存在');
  }
}

export async function removeSamlServiceProvider(id: number): Promise<void> {
  const user = currentUser();
  const deleted = await db
    .delete(samlServiceProviders)
    .where(and(eq(samlServiceProviders.id, id), tenantCondition(samlServiceProviders, user)))
    .returning({ id: samlServiceProviders.id });
  requireRow(deleted[0], 'SAML 服务提供方不存在');
}

interface ParsedSpMetadata {
  entityId: string;
  acsUrls: string[];
  sloUrl: string | null;
  nameIdFormat: SamlNameIdFormat;
}

const SAML_HTTP_POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

function parseSpMetadataXml(xml: string): ParsedSpMetadata {
  const root = parseXmlRoot(xml);
  const candidates = localNameOf(root) === 'EntityDescriptor' ? [root] : findElements(root, 'EntityDescriptor');
  let entityDescriptor: Element | null = null;
  let spDescriptor: Element | null = null;
  for (const candidate of candidates) {
    const sp = findElements(candidate, 'SPSSODescriptor')[0];
    if (sp) {
      entityDescriptor = candidate;
      spDescriptor = sp;
      break;
    }
  }
  if (!entityDescriptor || !spDescriptor) {
    throw new HTTPException(400, { message: 'SP Metadata 缺少 EntityDescriptor / SPSSODescriptor' });
  }
  const entityId = entityDescriptor.getAttribute('entityID')?.trim() ?? '';
  if (!entityId || entityId.length > 512) {
    throw new HTTPException(400, { message: 'SP Metadata 缺少合法的 entityID' });
  }

  const acsServices = findElements(spDescriptor, 'AssertionConsumerService');
  const acsWithBinding = acsServices
    .map((element) => ({
      location: element.getAttribute('Location')?.trim() ?? '',
      isPost: element.getAttribute('Binding')?.trim() === SAML_HTTP_POST_BINDING,
    }))
    .filter((item) => item.location && isHttpUrl(item.location) && item.location.length <= 1024);
  const acsUrls = Array.from(
    new Set([...acsWithBinding.filter((item) => item.isPost), ...acsWithBinding].map((item) => item.location)),
  );
  if (acsUrls.length === 0) {
    throw new HTTPException(400, { message: 'SP Metadata 缺少合法的 AssertionConsumerService Location' });
  }

  const sloUrl =
    findElements(spDescriptor, 'SingleLogoutService')
      .map((element) => element.getAttribute('Location')?.trim() ?? '')
      .find((location) => location && isHttpUrl(location) && location.length <= 1024) ?? null;

  const formatText = textOf(findElements(spDescriptor, 'NameIDFormat')[0] ?? null);
  const nameIdFormat: SamlNameIdFormat = formatText.includes('persistent')
    ? 'persistent'
    : formatText.includes('transient')
      ? 'transient'
      : 'emailAddress';

  return { entityId, acsUrls, sloUrl, nameIdFormat };
}

function deriveSpName(entityId: string): string {
  try {
    const hostname = new URL(entityId).hostname;
    if (hostname) return hostname.slice(0, 100);
  } catch {
    // entityID 也可以是 URN 等非 URL 标识
  }
  return entityId.slice(0, 100) || 'SAML SP';
}

/** 解析 SP Metadata XML 创建服务提供方；名称/编码缺省由 EntityID 派生 */
export async function importSamlServiceProviderMetadata(
  input: ImportSamlSpMetadataInput,
): Promise<SamlServiceProvider> {
  const parsed = parseSpMetadataXml(input.metadataXml);
  const name = input.name?.trim() || deriveSpName(parsed.entityId);
  const code =
    input.code?.trim() || `sp_${crypto.createHash('sha256').update(parsed.entityId).digest('hex').slice(0, 12)}`;
  return createSamlServiceProvider({
    name,
    code,
    entityId: parsed.entityId,
    acsUrls: parsed.acsUrls,
    sloUrl: parsed.sloUrl ?? '',
    nameIdFormat: parsed.nameIdFormat,
    remark: '通过 SP Metadata 导入',
  });
}

// ─── IdP Metadata ───────────────────────────────────────────────────────────

export async function buildSamlIdpMetadata(): Promise<string> {
  const material = await getActiveSigningMaterial();
  const keyDescriptors = material.certificates
    .map(
      (cert) => `  <md:KeyDescriptor use="signing">
    <ds:KeyInfo>
      <ds:X509Data>
        <ds:X509Certificate>${escapeHtml(certificateBase64(cert))}</ds:X509Certificate>
      </ds:X509Data>
    </ds:KeyInfo>
  </md:KeyDescriptor>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${escapeHtml(idpEntityId())}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol" WantAuthnRequestsSigned="false">
${keyDescriptors}
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</md:NameIDFormat>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:transient</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${escapeHtml(idpSsoUrl())}"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${escapeHtml(idpSsoUrl())}"/>
    <md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${escapeHtml(idpSloUrl())}"/>
    <md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${escapeHtml(idpSloUrl())}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>
`;
}

// ─── SSO 请求处理 ───────────────────────────────────────────────────────────

export async function createSamlSsoTicket(
  encodedRequest: string,
  relayState: string | null,
  redirectBinding: boolean,
): Promise<{ frontendRedirectUrl: string }> {
  if (relayState && relayState.length > 512) throw new HTTPException(400, { message: 'RelayState 过长' });
  const xml = decodeSamlRequest(encodedRequest, redirectBinding);
  const request = parseAuthnRequestXml(xml);
  const [sp] = await db
    .select()
    .from(samlServiceProviders)
    .where(and(eq(samlServiceProviders.entityId, request.issuer), eq(samlServiceProviders.status, 'enabled')))
    .limit(1);
  if (!sp) throw new HTTPException(400, { message: '未注册或已禁用的 SAML 服务提供方' });
  if (sp.acsUrls.length === 0) throw new HTTPException(400, { message: 'SAML 服务提供方未配置 ACS URL' });
  const acsUrl = request.acsUrl && sp.acsUrls.includes(request.acsUrl) ? request.acsUrl : sp.acsUrls[0];
  if (request.acsUrl && !sp.acsUrls.includes(request.acsUrl)) {
    throw new HTTPException(400, { message: 'AuthnRequest 的 ACS URL 不在登记列表中' });
  }
  const ticket = await storeTicket({
    kind: 'sso',
    spId: sp.id,
    tenantId: sp.tenantId,
    requestId: request.id,
    acsUrl,
    relayState: relayState || null,
  });
  return { frontendRedirectUrl: frontendUrl('/saml/authorize', { ticket }) };
}

async function getEnabledSamlServiceProviderById(ticket: SamlTicket): Promise<SamlServiceProviderRow> {
  const [sp] = await db
    .select()
    .from(samlServiceProviders)
    .where(
      and(
        eq(samlServiceProviders.id, ticket.spId),
        exactTenantCondition(samlServiceProviders.tenantId, ticket.tenantId),
        eq(samlServiceProviders.status, 'enabled'),
      ),
    )
    .limit(1);
  requireRow(sp, 'SAML 服务提供方不存在或已禁用', 400);
  return sp;
}

async function resolveCurrentSamlUser(sp: SamlServiceProviderRow) {
  const auth = currentUser();
  const subject = await loadSubjectRow(auth.userId);
  const verdict = checkSubjectLiveness(subject);
  if (!verdict.ok) throw new HTTPException(verdict.status, { message: verdict.message });
  if (sp.tenantId !== null && verdict.row.tenantId !== sp.tenantId) {
    throw new HTTPException(403, { message: '当前用户不属于该服务提供方的租户' });
  }
  const session = auth.jti ? await getSession(auth.jti) : null;
  return {
    user: verdict.row,
    sessionId: session?.sessionId ?? auth.jti ?? randomId(),
    authTime: session?.loginAt ?? new Date(),
    authMethods: session?.authMethods?.length ? session.authMethods : ['pwd'],
  };
}

function buildNameId(user: { id: number; email: string | null; username: string }, format: SamlNameIdFormat): string {
  if (format === 'persistent') return String(user.id);
  if (format === 'transient') return randomId();
  return user.email || user.username;
}

function attributeValueToString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    const object = value as { code?: unknown };
    return typeof object.code === 'string' ? object.code : JSON.stringify(value);
  }
  return String(value);
}

function buildAttributeStatement(attributeMapping: Record<string, string>, claims: Record<string, unknown>): string {
  const mapping = Object.keys(attributeMapping).length > 0 ? attributeMapping : SAML_DEFAULT_ATTRIBUTE_MAPPING;
  const attributes: string[] = [];
  for (const [attributeName, claimKey] of Object.entries(mapping)) {
    const value = claims[claimKey];
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value) ? value : [value];
    const valuesXml = values
      .filter((item) => item !== undefined && item !== null)
      .map((item) => `<saml:AttributeValue>${escapeHtml(attributeValueToString(item))}</saml:AttributeValue>`)
      .join('');
    if (!valuesXml) continue;
    attributes.push(`      <saml:Attribute Name="${escapeHtml(attributeName)}">${valuesXml}</saml:Attribute>`);
  }
  if (attributes.length === 0) return '';
  return `    <saml:AttributeStatement>\n${attributes.join('\n')}\n    </saml:AttributeStatement>`;
}

function signAssertion(assertionId: string, xml: string, privateKeyPem: string, certificatePem: string): string {
  const sig = new SignedXml({
    privateKey: privateKeyPem,
    publicCert: certificatePem,
    signatureAlgorithm: XMLDSIG_RSA_SHA256,
    canonicalizationAlgorithm: XMLDSIG_EXC_C14N,
  });
  sig.addReference({
    xpath: `//*[local-name()='Assertion' and @ID='${assertionId}']`,
    digestAlgorithm: XMLDSIG_SHA256,
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', XMLDSIG_EXC_C14N],
  });
  sig.computeSignature(xml, {
    location: {
      reference: `//*[local-name()='Assertion' and @ID='${assertionId}']/*[local-name()='Issuer']`,
      action: 'after',
    },
  });
  return sig.getSignedXml();
}

export async function createSamlAuthorizeResponse(ticketValue: string) {
  const ticket = await consumeTicket(ticketValue);
  if (ticket.kind !== 'sso') throw new HTTPException(400, { message: 'SAML 请求票据类型不匹配' });
  const sp = await getEnabledSamlServiceProviderById(ticket);
  const { user, sessionId, authTime } = await resolveCurrentSamlUser(sp);
  const claims = await buildOidcClaims(user, ['profile', 'email', 'roles', 'groups', 'tenant']);
  const nameId = buildNameId(
    { id: user.id, email: user.email, username: user.username },
    sp.nameIdFormat as SamlNameIdFormat,
  );
  const now = new Date();
  const issueInstant = iso(now);
  const notBefore = iso(new Date(now.getTime() - 30_000));
  const notOnOrAfter = iso(new Date(now.getTime() + 5 * 60_000));
  const assertionId = randomId();
  const assertionXml = `  <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${issueInstant}">
    <saml:Issuer>${escapeHtml(idpEntityId())}</saml:Issuer>
    <saml:Subject>
      <saml:NameID Format="${escapeHtml(SAML_NAME_ID_URNS[sp.nameIdFormat as SamlNameIdFormat])}">${escapeHtml(nameId)}</saml:NameID>
      <saml:SubjectConfirmation Method="${SAML_BEARER_CONFIRMATION}">
        <saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${escapeHtml(ticket.acsUrl)}" InResponseTo="${escapeHtml(ticket.requestId)}"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">
      <saml:AudienceRestriction>
        <saml:Audience>${escapeHtml(sp.entityId)}</saml:Audience>
      </saml:AudienceRestriction>
    </saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${iso(authTime)}" SessionIndex="${escapeHtml(sessionId)}">
      <saml:AuthnContext>
        <saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified</saml:AuthnContextClassRef>
      </saml:AuthnContext>
    </saml:AuthnStatement>
${buildAttributeStatement(sp.attributeMapping ?? {}, claims as Record<string, unknown>)}
  </saml:Assertion>`;
  const material = await getActiveSigningMaterial();
  const privateKeyPem = material.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const signedAssertion = signAssertion(assertionId, assertionXml, privateKeyPem, material.certificatePem);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${randomId()}" Version="2.0" IssueInstant="${issueInstant}" Destination="${escapeHtml(ticket.acsUrl)}" InResponseTo="${escapeHtml(ticket.requestId)}">
  <saml:Issuer>${escapeHtml(idpEntityId())}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="${SAML_STATUS_SUCCESS}"/>
  </samlp:Status>
${signedAssertion}
</samlp:Response>`;
  return {
    acsUrl: ticket.acsUrl,
    samlResponse: Buffer.from(xml, 'utf8').toString('base64'),
    relayState: ticket.relayState,
  };
}

// ─── SLO 请求处理 ────────────────────────────────────────────────────────────

export async function createSamlSloTicket(
  encodedRequest: string,
  relayState: string | null,
  redirectBinding: boolean,
): Promise<{ frontendRedirectUrl: string }> {
  if (relayState && relayState.length > 512) throw new HTTPException(400, { message: 'RelayState 过长' });
  const request = parseLogoutRequestXml(decodeSamlRequest(encodedRequest, redirectBinding));
  const [sp] = await db
    .select()
    .from(samlServiceProviders)
    .where(and(eq(samlServiceProviders.entityId, request.issuer), eq(samlServiceProviders.status, 'enabled')))
    .limit(1);
  if (!sp) throw new HTTPException(400, { message: '未注册或已禁用的 SAML 服务提供方' });
  if (!sp.sloUrl) throw new HTTPException(400, { message: 'SAML 服务提供方未配置 SLO URL' });
  const ticket = await storeTicket({
    kind: 'slo',
    spId: sp.id,
    tenantId: sp.tenantId,
    requestId: request.id,
    relayState: relayState || null,
  });
  return { frontendRedirectUrl: frontendUrl('/saml/logout', { ticket }) };
}

function signLogoutResponse(privateKeyPem: string, certificatePem: string, xml: string): string {
  const sig = new SignedXml({
    privateKey: privateKeyPem,
    publicCert: certificatePem,
    signatureAlgorithm: XMLDSIG_RSA_SHA256,
    canonicalizationAlgorithm: XMLDSIG_EXC_C14N,
  });
  sig.addReference({
    xpath: "//*[local-name()='LogoutResponse']",
    digestAlgorithm: XMLDSIG_SHA256,
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', XMLDSIG_EXC_C14N],
  });
  sig.computeSignature(xml, {
    location: { reference: "//*[local-name()='LogoutResponse']/*[local-name()='Issuer']", action: 'after' },
  });
  return sig.getSignedXml();
}

export async function createSamlLogoutResponse(ticketValue: string) {
  const ticket = await consumeTicket(ticketValue);
  if (ticket.kind !== 'slo') throw new HTTPException(400, { message: 'SAML 请求票据类型不匹配' });
  const sp = await getEnabledSamlServiceProviderById(ticket);
  if (!sp.sloUrl) throw new HTTPException(400, { message: 'SAML 服务提供方未配置 SLO URL' });
  const now = new Date();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${randomId()}" Version="2.0" IssueInstant="${iso(now)}" Destination="${escapeHtml(sp.sloUrl)}" InResponseTo="${escapeHtml(ticket.requestId)}">
  <saml:Issuer>${escapeHtml(idpEntityId())}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="${SAML_STATUS_SUCCESS}"/>
  </samlp:Status>
</samlp:LogoutResponse>`;
  const material = await getActiveSigningMaterial();
  const privateKeyPem = material.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const signed = signLogoutResponse(privateKeyPem, material.certificatePem, xml);
  return {
    sloUrl: sp.sloUrl,
    samlResponse: Buffer.from(signed, 'utf8').toString('base64'),
    relayState: ticket.relayState,
  };
}
