import { OpenAPIHono } from '@hono/zod-openapi';
import { Readable } from 'node:stream';
import { HTTPException } from 'hono/http-exception';
import { hostFileContract } from '@zenith/shared/ops';
import { assertRemoteHostAccess } from '../../lib/host-access';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { ErrorResponse, jsonContent, okBody, validationHook } from '../../lib/openapi-schemas';

import { attachmentDisposition } from '../../lib/content-disposition';
import { lazyService } from '../../lib/lazy-service';
const { hostFileDownload, hostFileHome, hostFileList, hostFileReadText, hostFileUpload } = lazyService(
  () => import('../../services/ops/host-files.service'),
);
const { assertContentLengthWithinLimit } = lazyService(() => import('../../services/ops/terminal-files.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const homeRoute = defineContractRoute(hostFileContract.home, {
  handler: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await hostFileHome(hostId)), 200);
  },
});

const listRoute = defineContractRoute(hostFileContract.list, {
  handler: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await hostFileList(hostId, c.req.valid('query').path)), 200);
  },
});

const readRoute = defineContractRoute(hostFileContract.content, {
  handler: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await hostFileReadText(hostId, c.req.valid('query').path)), 200);
  },
});

const writeRoute = defineAutoDurableContractRoute(hostFileContract.saveContent, {
  responses: { 409: { content: jsonContent(ErrorResponse), description: '文件已被修改' } },
  prepare: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
  },
});

const createEntryRoute = defineAutoDurableContractRoute(hostFileContract.create, {
  prepare: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
  },
});

const renameRoute = defineAutoDurableContractRoute(hostFileContract.rename, {
  prepare: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
  },
});

const deleteRoute = defineAutoDurableContractRoute(hostFileContract.remove, {
  prepare: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
  },
});

const chmodRoute = defineAutoDurableContractRoute(hostFileContract.chmod, {
  prepare: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
  },
});

const downloadRoute = defineContractRoute(hostFileContract.download, {
  handler: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
    const file = await hostFileDownload(hostId, c.req.valid('query').path);
    return new Response(Readable.toWeb(file.stream) as ReadableStream, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(file.size),
        'Content-Disposition': attachmentDisposition(file.fileName),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
});

const uploadRoute = defineContractRoute(hostFileContract.upload, {
  handler: async (c) => {
    const { hostId } = c.req.valid('param');
    await assertRemoteHostAccess(c, hostId);
    await assertContentLengthWithinLimit(c.req.header('content-length'));
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) throw new HTTPException(400, { message: '未选择文件' });
    return c.json(
      okBody(await hostFileUpload(hostId, typeof body.path === 'string' ? body.path : '/', file), '上传成功'),
      200,
    );
  },
});

router.openapiRoutes([
  homeRoute,
  listRoute,
  readRoute,
  writeRoute,
  createEntryRoute,
  renameRoute,
  deleteRoute,
  chmodRoute,
  downloadRoute,
  uploadRoute,
] as const);

export default router;
