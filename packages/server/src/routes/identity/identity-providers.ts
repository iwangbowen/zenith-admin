import { OpenAPIHono } from '@hono/zod-openapi';
import { identityProviderContract } from '@zenith/shared/identity';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  createIdentityProvider,
  deleteIdentityProvider,
  exportIdentityProviderSamlMetadata,
  getIdentityProvider,
  getIdentityProviderBeforeAudit,
  importIdentityProviderSamlMetadata,
  listIdentityProviders,
  searchIdentityProviderUsers,
  syncIdentityProviderUsers,
  testIdentityProviderConnection,
  updateIdentityProvider,
} = lazyService(() => import('../../services/identity/identity-providers.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const testConnectionRoute = defineContractRoute(identityProviderContract.test, {
  handler: async (c) => c.json(okBody(await testIdentityProviderConnection(c.req.valid('param').id)), 200),
});

const searchDirectoryUsersRoute = defineContractRoute(identityProviderContract.ldapUsers, {
  handler: async (c) =>
    c.json(okBody(await searchIdentityProviderUsers(c.req.valid('param').id, c.req.valid('query'))), 200),
});

const syncDirectoryUsersRoute = defineContractRoute(identityProviderContract.sync, {
  handler: async (c) =>
    c.json(okBody(await syncIdentityProviderUsers(c.req.valid('param').id, c.req.valid('json')), '同步完成'), 200),
});

const samlMetadataRoute = defineContractRoute(identityProviderContract.samlMetadata, {
  handler: async (c) => c.json(okBody(await exportIdentityProviderSamlMetadata(c.req.valid('param').id)), 200),
});

const importSamlMetadataRoute = defineContractRoute(identityProviderContract.importSamlMetadata, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const before = await getIdentityProviderBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    return c.json(okBody(await importIdentityProviderSamlMetadata(id, c.req.valid('json')), '导入成功'), 200);
  },
});

mountCrud(
  router,
  identityProviderContract,
  {
    list: listIdentityProviders,
    get: getIdentityProvider,
    create: createIdentityProvider,
    update: updateIdentityProvider,
    remove: deleteIdentityProvider,
  },
  {},
  [testConnectionRoute, searchDirectoryUsersRoute, syncDirectoryUsersRoute, samlMetadataRoute, importSamlMetadataRoute],
);

export default router;
