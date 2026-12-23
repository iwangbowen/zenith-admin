import { OpenAPIHono, createRoute, defineOpenAPIRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { samlIdpContract } from '@zenith/shared/open-platform';
import { defineContractRoute } from '../../lib/contract-route';
import { lazyService } from '../../lib/lazy-service';
import { validationHook, okBody, commonErrorResponses } from '../../lib/openapi-schemas';
import { mountCrud } from '../_crud';

const {
  listSamlServiceProviders,
  getSamlServiceProvider,
  createSamlServiceProvider,
  updateSamlServiceProvider,
  removeSamlServiceProvider,
  importSamlServiceProviderMetadata,
  buildSamlIdpMetadata,
  createSamlSsoTicket,
  createSamlAuthorizeResponse,
  createSamlSloTicket,
  createSamlLogoutResponse,
} = lazyService(() => import('../../services/open-platform/saml-idp.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const importMetadataRoute = defineContractRoute(samlIdpContract.importMetadata, {
  handler: async (c) => c.json(okBody(await importSamlServiceProviderMetadata(c.req.valid('json')), '导入成功'), 200),
});

const authorizeRoute = defineContractRoute(samlIdpContract.authorize, {
  handler: async (c) => c.json(okBody(await createSamlAuthorizeResponse(c.req.valid('json').ticket)), 200),
});

const logoutRespondRoute = defineContractRoute(samlIdpContract.logoutRespond, {
  handler: async (c) => c.json(okBody(await createSamlLogoutResponse(c.req.valid('json').ticket)), 200),
});

const metadataRoute = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/metadata',
    tags: ['SamlIdp'],
    summary: 'SAML IdP Metadata XML',
    security: [],
    responses: {
      200: {
        description: 'IdP Metadata XML',
        content: { 'application/xml': { schema: z.string() } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    c.header('Content-Type', 'application/samlmetadata+xml; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(await buildSamlIdpMetadata(), 200);
  },
});

function redirectResponse(c: Context, location: string) {
  return c.redirect(location, 302);
}

const ssoGetRoute = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/sso',
    tags: ['SamlIdp'],
    summary: 'SAML IdP SSO 入口（HTTP-Redirect 绑定）',
    security: [],
    responses: {
      302: { description: '跳转到前端 SAML 授权页' },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const raw = c.req.query('SAMLRequest');
    if (!raw) throw new HTTPException(400, { message: '缺少 SAMLRequest' });
    const relayState = c.req.query('RelayState') ?? null;
    const { frontendRedirectUrl } = await createSamlSsoTicket(raw, relayState, true);
    return redirectResponse(c, frontendRedirectUrl);
  },
});

const ssoPostRoute = defineOpenAPIRoute({
  route: createRoute({
    method: 'post',
    path: '/sso',
    tags: ['SamlIdp'],
    summary: 'SAML IdP SSO 入口（HTTP-POST 绑定）',
    security: [],
    responses: {
      302: { description: '跳转到前端 SAML 授权页' },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const body = await c.req.parseBody();
    const raw = body['SAMLRequest'];
    if (typeof raw !== 'string' || !raw) throw new HTTPException(400, { message: '缺少 SAMLRequest' });
    const relayState = typeof body['RelayState'] === 'string' ? body['RelayState'] : null;
    const { frontendRedirectUrl } = await createSamlSsoTicket(raw, relayState, false);
    return redirectResponse(c, frontendRedirectUrl);
  },
});

const sloGetRoute = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/slo',
    tags: ['SamlIdp'],
    summary: 'SAML IdP SLO 入口（HTTP-Redirect 绑定）',
    security: [],
    responses: {
      302: { description: '跳转到前端 SAML 登出页' },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const raw = c.req.query('SAMLRequest');
    if (!raw) throw new HTTPException(400, { message: '缺少 SAMLRequest' });
    const relayState = c.req.query('RelayState') ?? null;
    const { frontendRedirectUrl } = await createSamlSloTicket(raw, relayState, true);
    return redirectResponse(c, frontendRedirectUrl);
  },
});

const sloPostRoute = defineOpenAPIRoute({
  route: createRoute({
    method: 'post',
    path: '/slo',
    tags: ['SamlIdp'],
    summary: 'SAML IdP SLO 入口（HTTP-POST 绑定）',
    security: [],
    responses: {
      302: { description: '跳转到前端 SAML 登出页' },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const body = await c.req.parseBody();
    const raw = body['SAMLRequest'];
    if (typeof raw !== 'string' || !raw) throw new HTTPException(400, { message: '缺少 SAMLRequest' });
    const relayState = typeof body['RelayState'] === 'string' ? body['RelayState'] : null;
    const { frontendRedirectUrl } = await createSamlSloTicket(raw, relayState, false);
    return redirectResponse(c, frontendRedirectUrl);
  },
});

mountCrud(
  router,
  samlIdpContract,
  {
    list: listSamlServiceProviders,
    get: getSamlServiceProvider,
    create: createSamlServiceProvider,
    update: updateSamlServiceProvider,
    remove: removeSamlServiceProvider,
  },
  {},
  [importMetadataRoute, authorizeRoute, logoutRespondRoute],
);

router.openapiRoutes([metadataRoute, ssoGetRoute, ssoPostRoute, sloGetRoute, sloPostRoute] as const);

export default router;
