import { OpenAPIHono } from '@hono/zod-openapi';
import { Readable } from 'node:stream';
import { HTTPException } from 'hono/http-exception';
import { sshSftpContract } from '@zenith/shared/ops';
import { currentUser } from '../../lib/context';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { ErrorResponse, jsonContent, okBody, validationHook } from '../../lib/openapi-schemas';

import { attachmentDisposition } from '../../lib/content-disposition';
import { lazyService } from '../../lib/lazy-service';
const { sftpHome, sftpList, sftpReadText, sftpDownload, sftpUpload } = lazyService(
  () => import('../../services/ops/ssh-sftp.service'),
);
const { assertContentLengthWithinLimit } = lazyService(() => import('../../services/ops/terminal-files.service'));

/**
 * SSH 远程文件（SFTP）路由
 *
 * 全部操作以 profileId 为路径参数。
 * 权限：system:terminal:execute（与 Web 终端一致）。所有操作针对 SSH 配置对应的远程主机，
 * 配置归属校验在 service 层（getSshConnectParams 按 userId 过滤）完成，杜绝越权访问他人主机。
 */
const router = new OpenAPIHono({ defaultHook: validationHook });

const homeRoute = defineContractRoute(sshSftpContract.home, {
  handler: async (c) => {
    const user = currentUser();
    return c.json(okBody(await sftpHome(user.userId, Number(c.req.valid('param').profileId))), 200);
  },
});

const listRoute = defineContractRoute(sshSftpContract.list, {
  handler: async (c) => {
    const user = currentUser();
    return c.json(
      okBody(await sftpList(user.userId, Number(c.req.valid('param').profileId), c.req.valid('query').path)),
      200,
    );
  },
});

const readContentRoute = defineContractRoute(sshSftpContract.content, {
  handler: async (c) => {
    const user = currentUser();
    return c.json(
      okBody(await sftpReadText(user.userId, Number(c.req.valid('param').profileId), c.req.valid('query').path)),
      200,
    );
  },
});

const writeContentRoute = defineAutoDurableContractRoute(sshSftpContract.saveContent, {
  responses: { 409: { content: jsonContent(ErrorResponse), description: '文件已被他人修改' } },
});

const createEntryRoute = defineAutoDurableContractRoute(sshSftpContract.create, {});

const renameEntryRoute = defineAutoDurableContractRoute(sshSftpContract.rename, {});

const deleteEntryRoute = defineAutoDurableContractRoute(sshSftpContract.remove, {});

const chmodEntryRoute = defineAutoDurableContractRoute(sshSftpContract.chmod, {});

const downloadRoute = defineContractRoute(sshSftpContract.download, {
  responses: { 404: { content: jsonContent(ErrorResponse), description: '文件不存在' } },
  handler: async (c) => {
    const user = currentUser();
    const { stream, fileName } = await sftpDownload(
      user.userId,
      Number(c.req.valid('param').profileId),
      c.req.valid('query').path,
    );
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': attachmentDisposition(fileName),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
});

const uploadRoute = defineContractRoute(sshSftpContract.upload, {
  responses: { 400: { content: jsonContent(ErrorResponse), description: '未选择文件或目标无效' } },
  handler: async (c) => {
    const user = currentUser();
    const profileId = Number(c.req.valid('param').profileId);
    await assertContentLengthWithinLimit(c.req.header('content-length'));
    const body = await c.req.parseBody();
    const dirPath = typeof body.path === 'string' ? body.path : '/';
    const file = body.file;
    if (!(file instanceof File)) {
      throw new HTTPException(400, { message: '未选择文件' });
    }
    return c.json(okBody(await sftpUpload(user.userId, profileId, dirPath, file), '上传成功'), 200);
  },
});

router.openapiRoutes([
  homeRoute,
  listRoute,
  readContentRoute,
  writeContentRoute,
  createEntryRoute,
  renameEntryRoute,
  deleteEntryRoute,
  chmodEntryRoute,
  downloadRoute,
  uploadRoute,
] as const);

export default router;
