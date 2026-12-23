/** 身份源服务 barrel：实现按职责拆在 ./identity-providers/ 子目录，本文件保持原公开导出面。 */
export {
  mapIdentityProvider,
  listIdentityProviders,
  getIdentityProvider,
  createIdentityProvider,
  updateIdentityProvider,
  deleteIdentityProvider,
  getIdentityProviderBeforeAudit,
} from './identity-providers/crud';
export { discoverEnterpriseIdentityProviders, getUsableDirectoryProvider } from './identity-providers/discovery';
export {
  mapDirectoryProfile,
  searchDirectoryEntries,
  searchIdentityProviderUsers,
  syncIdentityProviderUsers,
} from './identity-providers/directory';
export { testIdentityProviderConnection } from './identity-providers/connection-test';
export {
  exportIdentityProviderSamlMetadata,
  importIdentityProviderSamlMetadata,
} from './identity-providers/saml-metadata.service';
export {
  generateEnterpriseAuthUrl,
  findOrCreateUserForProvider,
  syncUserForProvider,
  handleEnterpriseLdapLogin,
  handleEnterpriseOidcCallback,
  handleEnterpriseSamlAcs,
  exchangeEnterpriseSamlTicket,
} from './identity-providers/enterprise';
