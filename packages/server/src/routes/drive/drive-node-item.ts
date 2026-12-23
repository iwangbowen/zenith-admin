import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { hasPermission } from '../../lib/context';
import { driveNodeContract } from '@zenith/shared/drive';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { ErrorResponse, errBody, jsonContent, okBody, validationHook } from '../../lib/openapi-schemas';
import { parseRangeHeader, rangeNotSatisfiable, supportsRange } from '../../lib/http-range';

import { binaryResponses, streamStoredContent } from './drive-nodes';
import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { ensureNodeRole } = lazyService(() => import('../../services/drive/drive-access.service'));
const { getDriveNodeAccessUrl, openDriveNodeContent, prepareDriveNodeContent, readDriveNodeThumbnail } = lazyService(
  () => import('../../services/drive/drive-content.service'),
);
const { listNodeActivities } = lazyService(() => import('../../services/drive/drive-activity.service'));
const { ensureDriveNodeExists, getDriveNodeDetail, renameDriveNode } = lazyService(
  () => import('../../services/drive/drive-nodes.service'),
);
const { getDriveNodePermissions, getDriveNodePermissionsBeforeAudit, saveDriveNodePermissions, setDriveNodeInherit } =
  lazyService(() => import('../../services/drive/drive-permissions.service'));
const { deleteDriveNodeVersion, listDriveNodeVersions, restoreDriveNodeVersion, uploadDriveNodeVersion } = lazyService(
  () => import('../../services/drive/drive-upload.service'),
);
const { setDriveNodeStar } = lazyService(() => import('../../services/drive/drive-views.service'));
const {
  createDriveNodeComment,
  deleteDriveNodeComment,
  listDriveNodeComments,
  lockDriveNode,
  setDriveNodeTags,
  unlockDriveNode,
} = lazyService(() => import('../../services/drive/drive-extras.service'));
const { createDriveShareLink, listNodeShareLinks } = lazyService(
  () => import('../../services/drive/drive-share.service'),
);
const { heartbeatDriveNodePresence, leaveDriveNodePresence, listDriveNodePresence } = lazyService(
  () => import('../../services/drive/drive-presence.service'),
);
const { sendDriveNodeToChat } = lazyService(() => import('../../services/drive/drive-interop.service'));

/**
 * 网盘单节点路由。
 * 与 drive-nodes.ts（静态路径）拆成两个路由器顺序挂载在同一路径：静态路径先于 /{id}，
 * 同时避免单个 openapiRoutes 元组过大触发 TS2589。
 */
const router = new OpenAPIHono({ defaultHook: validationHook });

const renameRoute = defineContractRoute(driveNodeContract.rename, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const before = await ensureDriveNodeExists(id);
    setAuditBeforeData(c, { id, name: before.name });
    return c.json(okBody(await renameDriveNode(id, c.req.valid('json').name), '已重命名'), 200);
  },
});

const contentRoute = defineContractRoute(driveNodeContract.content, {
  responses: binaryResponses,
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { download, version } = c.req.valid('query');
    if (download && !(await hasPermission('drive:node:download'))) {
      throw new HTTPException(403, { message: '没有文件下载权限' });
    }
    const prepared = await prepareDriveNodeContent(id, !!download, version);
    const { file, node } = prepared;
    const range = supportsRange(file.provider) ? parseRangeHeader(c.req.header('range'), file.size) : null;
    if (range === 'invalid') return rangeNotSatisfiable(file.size, { 'Cache-Control': 'private, no-store' });
    const stored = await openDriveNodeContent(prepared, range);
    return streamStoredContent({
      stream: stored.stream,
      contentType: stored.contentType,
      fileName: node.name,
      size: file.size,
      provider: file.provider,
      range,
      download: !!download,
      etag: `"d${file.id}-${file.size}"`,
    });
  },
});

const thumbnailRoute = defineContractRoute(driveNodeContract.thumbnail, {
  responses: binaryResponses,
  handler: async (c) => {
    const { stored, file } = await readDriveNodeThumbnail(c.req.valid('param').id);
    return new Response(stored.stream, {
      status: 200,
      headers: {
        'Content-Type': stored.contentType,
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=86400',
        ETag: `"t${file.id}"`,
      },
    });
  },
});

const accessUrlRoute = defineContractRoute(driveNodeContract.accessUrl, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { purpose } = c.req.valid('query');
    return c.json(okBody(await getDriveNodeAccessUrl(id, purpose)), 200, { 'Cache-Control': 'private, no-store' });
  },
});

// ─── 版本 ─────────────────────────────────────────────────────────────────────

const versionsRoute = defineContractRoute(driveNodeContract.versions, {
  handler: async (c) => c.json(okBody(await listDriveNodeVersions(c.req.valid('param').id)), 200),
});

const uploadVersionRoute = defineContractRoute(driveNodeContract.uploadVersion, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const body = await c.req.parseBody();
    const file = body.file;
    if (typeof (file as File)?.arrayBuffer !== 'function') return c.json(errBody('请选择要上传的文件', 400), 400);
    const comment = typeof body.comment === 'string' ? body.comment.slice(0, 500) : undefined;
    return c.json(okBody(await uploadDriveNodeVersion(id, file as File, comment), '已上传新版本'), 200);
  },
});

const versionContentRoute = defineContractRoute(driveNodeContract.versionContent, {
  responses: binaryResponses,
  handler: async (c) => {
    const { id, version } = c.req.valid('param');
    const prepared = await prepareDriveNodeContent(id, true, version);
    const stored = await openDriveNodeContent(prepared, null);
    return streamStoredContent({
      stream: stored.stream,
      contentType: stored.contentType,
      fileName: `v${version}-${prepared.node.name}`,
      size: prepared.file.size,
      provider: prepared.file.provider,
      range: null,
      download: true,
      etag: `"d${prepared.file.id}-${prepared.file.size}"`,
    });
  },
});

const versionRestoreRoute = defineContractRoute(driveNodeContract.restoreVersion, {
  handler: async (c) => {
    const { id, version } = c.req.valid('param');
    return c.json(okBody(await restoreDriveNodeVersion(id, version), '已回滚'), 200);
  },
});

const versionDeleteRoute = defineContractRoute(driveNodeContract.removeVersion, {
  handler: async (c) => {
    const { id, version } = c.req.valid('param');
    await deleteDriveNodeVersion(id, version);
    return c.json(okBody(null, '已删除'), 200);
  },
});

// ─── 授权 ─────────────────────────────────────────────────────────────────────

const permissionsRoute = defineContractRoute(driveNodeContract.permissions, {
  handler: async (c) => c.json(okBody(await getDriveNodePermissions(c.req.valid('param').id)), 200),
});

const savePermissionsRoute = defineContractRoute(driveNodeContract.savePermissions, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getDriveNodePermissionsBeforeAudit(id));
    const result = await saveDriveNodePermissions(id, c.req.valid('json'));
    setAuditAfterData(c, await getDriveNodePermissionsBeforeAudit(id));
    return c.json(okBody(result, '保存成功'), 200);
  },
});

const inheritRoute = defineContractRoute(driveNodeContract.setInherit, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await setDriveNodeInherit(id, c.req.valid('json')), '已更新'), 200);
  },
});

// ─── 动态 / 评论 / 收藏 / 标签 / 锁 / 外链 ─────────────────────────────────────

const activitiesRoute = defineContractRoute(driveNodeContract.activities, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const node = await ensureDriveNodeExists(id, { allowDeleted: true });
    await ensureNodeRole(node, 'viewer', '没有该文件的访问权限');
    return c.json(okBody(await listNodeActivities(id, c.req.valid('query'))), 200);
  },
});

const commentsRoute = defineContractRoute(driveNodeContract.comments, {
  handler: async (c) => c.json(okBody(await listDriveNodeComments(c.req.valid('param').id)), 200),
});

const createCommentRoute = defineContractRoute(driveNodeContract.createComment, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await createDriveNodeComment(id, c.req.valid('json')), '已评论'), 200);
  },
});

const deleteCommentRoute = defineContractRoute(driveNodeContract.removeComment, {
  handler: async (c) => {
    const { id, commentId } = c.req.valid('param');
    await deleteDriveNodeComment(id, commentId);
    return c.json(okBody(null, '已删除'), 200);
  },
});

const starRoute = defineContractRoute(driveNodeContract.star, {
  handler: async (c) => {
    await setDriveNodeStar(c.req.valid('param').id, true);
    return c.json(okBody(null, '已收藏'), 200);
  },
});

const unstarRoute = defineContractRoute(driveNodeContract.unstar, {
  handler: async (c) => {
    await setDriveNodeStar(c.req.valid('param').id, false);
    return c.json(okBody(null, '已取消收藏'), 200);
  },
});

const tagsRoute = defineContractRoute(driveNodeContract.setTags, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await setDriveNodeTags(id, c.req.valid('json').tagIds), '已更新'), 200);
  },
});

const lockRoute = defineContractRoute(driveNodeContract.lock, {
  responses: { 423: { content: jsonContent(ErrorResponse), description: '已被他人锁定' } },
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await lockDriveNode(id, c.req.valid('json')), '已锁定'), 200);
  },
});

const unlockRoute = defineContractRoute(driveNodeContract.unlock, {
  handler: async (c) => c.json(okBody(await unlockDriveNode(c.req.valid('param').id), '已解锁'), 200),
});

const nodeShareLinksRoute = defineContractRoute(driveNodeContract.shareLinks, {
  handler: async (c) => c.json(okBody(await listNodeShareLinks(c.req.valid('param').id)), 200),
});

const createShareLinkRoute = defineContractRoute(driveNodeContract.createShareLink, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await createDriveShareLink(id, c.req.valid('json')), '已创建'), 200);
  },
});

const presenceRoute = defineContractRoute(driveNodeContract.presence, {
  handler: async (c) =>
    c.json(okBody(await listDriveNodePresence(c.req.valid('param').id)), 200, { 'Cache-Control': 'private, no-store' }),
});

const heartbeatRoute = defineContractRoute(driveNodeContract.heartbeat, {
  handler: async (c) =>
    c.json(okBody(await heartbeatDriveNodePresence(c.req.valid('param').id)), 200, {
      'Cache-Control': 'private, no-store',
    }),
});

const leavePresenceRoute = defineContractRoute(driveNodeContract.leavePresence, {
  handler: async (c) => {
    await leaveDriveNodePresence(c.req.valid('param').id);
    return c.json(okBody(null), 200);
  },
});

const sendToChatRoute = defineContractRoute(driveNodeContract.sendToChat, {
  handler: async (c) =>
    c.json(okBody(await sendDriveNodeToChat(c.req.valid('param').id, c.req.valid('json')), '已发送到聊天'), 200),
});

mountCrud(router, driveNodeContract, { get: getDriveNodeDetail }, { exclude: ['list', 'removeBatch'] }, [
  renameRoute,
  contentRoute,
  thumbnailRoute,
  accessUrlRoute,
  versionsRoute,
  uploadVersionRoute,
  versionContentRoute,
  versionRestoreRoute,
  versionDeleteRoute,
  permissionsRoute,
  savePermissionsRoute,
  inheritRoute,
  activitiesRoute,
  commentsRoute,
  createCommentRoute,
  deleteCommentRoute,
  starRoute,
  unstarRoute,
  tagsRoute,
  lockRoute,
  unlockRoute,
  nodeShareLinksRoute,
  createShareLinkRoute,
  presenceRoute,
  heartbeatRoute,
  leavePresenceRoute,
  sendToChatRoute,
]);

export default router;
