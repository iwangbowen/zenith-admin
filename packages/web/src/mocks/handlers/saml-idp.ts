import { samlIdpContract } from '@zenith/shared/open-platform';
import type { SamlServiceProvider } from '@zenith/shared/open-platform';
import { mock } from '@/mocks/utils/contract';
import { mockDateTime } from '@/mocks/utils/date';
import { mockResource } from '@/mocks/utils/resource';

const store: SamlServiceProvider[] = [
  {
    id: 1,
    tenantId: null,
    name: '演示 SAML SP',
    code: 'demo_saml_sp',
    entityId: 'https://sp.example.com/saml/metadata',
    acsUrls: ['https://sp.example.com/saml/acs'],
    sloUrl: 'https://sp.example.com/saml/slo',
    nameIdFormat: 'emailAddress',
    attributeMapping: { email: 'email', username: 'preferred_username', displayName: 'name' },
    status: 'enabled',
    remark: 'Demo 服务提供方',
    createdAt: mockDateTime(),
    updatedAt: mockDateTime(),
  },
];

export const samlIdpHandlers = [
  mock(samlIdpContract.authorize, ({ ok }) => {
    const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_demo" Version="2.0"><saml:Issuer>http://localhost:3300/api/saml/idp</saml:Issuer></samlp:Response>`;
    return ok({
      acsUrl: 'https://sp.example.com/saml/acs',
      samlResponse: btoa(xml),
      relayState: null,
    });
  }),
  mock(samlIdpContract.importMetadata, ({ body, ok }) => {
    const entityId = /entityID="([^"]+)"/.exec(body.metadataXml)?.[1] || 'https://imported-sp.example.com/metadata';
    let host = entityId;
    try {
      host = new URL(entityId).hostname;
    } catch {}
    return ok({
      id: store.length + 100,
      tenantId: null,
      name: body.name?.trim() || host.slice(0, 100),
      code: body.code?.trim() || `sp_demo${Date.now().toString(16).slice(-8)}`,
      entityId,
      acsUrls: ['https://imported-sp.example.com/saml/acs'],
      sloUrl: null,
      nameIdFormat: 'emailAddress',
      attributeMapping: {},
      status: 'enabled',
      remark: '通过 SP Metadata 导入',
      createdAt: mockDateTime(),
      updatedAt: mockDateTime(),
    });
  }),
  mock(samlIdpContract.logoutRespond, ({ ok }) =>
    ok({
      sloUrl: 'https://sp.example.com/saml/slo',
      samlResponse: btoa('<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" />'),
      relayState: null,
    }),
  ),
  ...mockResource(samlIdpContract, {
    store,
    notFound: 'SAML 服务提供方不存在',
  }),
];
