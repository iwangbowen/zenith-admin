import { OpenAPIHono } from '@hono/zod-openapi';
import { sslCertificateContract } from '@zenith/shared/ops';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { fileBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { deleteSslCertificate, getSslCertificate, getSslCertificateDownload, listSslCertificates } = lazyService(
  () => import('../../services/ops/ssl-certificates.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const generateRoute = defineAutoDurableContractRoute(sslCertificateContract.generate, {});

const uploadRoute = defineAutoDurableContractRoute(sslCertificateContract.upload, {});
const downloadRoute = defineContractRoute(sslCertificateContract.download, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { kind = 'cert' } = c.req.valid('query');
    const download = await getSslCertificateDownload(id, kind);
    return fileBody(download.content, download.filename, download.contentType);
  },
});

mountCrud(
  router,
  sslCertificateContract,
  { list: listSslCertificates, get: getSslCertificate, remove: deleteSslCertificate },
  {
    messages: { remove: '证书已删除' },
  },
  [generateRoute, uploadRoute, downloadRoute],
);

export default router;
