import type { Context } from 'hono';
import { OpenAPIHono } from '@hono/zod-openapi';
import { fileAuditContract } from '@zenith/shared/platform';
import { defineContractRoute } from '../../lib/contract-route';
import { mountCrud } from '../_crud';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { getClientIp } from '../../lib/request-helpers';
import { attachmentDisposition, inlineOrAttachmentDisposition } from '../../lib/content-disposition';
import { parseRangeHeader, rangeContentHeaders, rangeNotSatisfiable, supportsRange } from '../../lib/http-range';
import { readStoredFile } from '../../lib/file-storage';
import { lazyService } from '../../lib/lazy-service';
import type { FileAuditRequestMeta } from '../../services/files/file-audit.service';
const { batchDownloadAuditFilesAsZip, getAuditFileDetail, getAuditFileForRead, listAuditFiles, logFileAuditAccess } =
  lazyService(() => import('../../services/files/file-audit.service'));

const fileAuditRouter = new OpenAPIHono({ defaultHook: validationHook });

function auditRequestMeta(c: Context): FileAuditRequestMeta {
  return {
    ip: getClientIp(c),
    userAgent: c.req.header('user-agent') ?? null,
  };
}

const detailRoute = defineContractRoute(fileAuditContract.detail, {
  responses: { 404: { description: '文件不存在' } },
  handler: async (c) => c.json(okBody(await getAuditFileDetail(c.req.valid('param').id, auditRequestMeta(c))), 200),
});

const contentRoute = defineContractRoute(fileAuditContract.content, {
  responses: {
    206: { description: '文件内容分片' },
    404: { description: '文件不存在' },
    416: { description: 'Range 不合法' },
  },
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { download } = c.req.valid('query');
    const { file, storageConfig } = await getAuditFileForRead(id);
    const etag = `"af-${file.id}-${file.size}"`;
    const cacheHeaders: Record<string, string> = {
      ETag: etag,
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': supportsRange(file.provider) ? 'bytes' : 'none',
    };
    const range = supportsRange(file.provider) ? parseRangeHeader(c.req.header('range'), file.size) : null;
    if (range === 'invalid') return rangeNotSatisfiable(file.size, cacheHeaders);
    const storedFile = await readStoredFile(file, storageConfig, range ?? undefined);
    await logFileAuditAccess(file, download ? 'download' : 'preview', auditRequestMeta(c));
    return new Response(storedFile.stream, {
      status: range ? 206 : 200,
      headers: {
        'Content-Type': storedFile.contentType,
        'Content-Disposition': inlineOrAttachmentDisposition(
          storedFile.contentType,
          storedFile.fileName,
          download === true,
        ),
        'X-Content-Type-Options': 'nosniff',
        ...rangeContentHeaders(range, file.size),
        ...cacheHeaders,
      },
    });
  },
});

const batchDownloadRoute = defineContractRoute(fileAuditContract.batchDownload, {
  responses: { 400: { description: '未选择文件' }, 404: { description: '部分文件不存在或无权访问' } },
  handler: async (c) => {
    const { ids } = c.req.valid('json');
    const { stream, filename } = await batchDownloadAuditFilesAsZip(ids, auditRequestMeta(c));
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': attachmentDisposition(filename),
        'Cache-Control': 'private, no-store',
      },
    });
  },
});

// 列表由 mountCrud 派生；详情需要请求元信息（IP / UA）并记录访问日志，保留显式路由
mountCrud(fileAuditRouter, fileAuditContract, { list: listAuditFiles }, { exclude: ['detail'] }, [
  detailRoute,
  contentRoute,
  batchDownloadRoute,
]);

export default fileAuditRouter;
