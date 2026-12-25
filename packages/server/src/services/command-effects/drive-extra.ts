import { HTTPException } from 'hono/http-exception';
import {
  copyDriveNodes,
  deleteDriveNodes,
  emptyRecycle,
  purgeDriveNodes,
  restoreDriveNodes,
} from '../drive/drive-nodes.service';
import { saveFromDriveShare } from '../drive/drive-share.service';
import { deleteDriveNodeVersion, restoreDriveNodeVersion } from '../drive/drive-upload.service';
import { inputBody, inputParams, inputQuery, registerPayloadEffect } from './payload';

export function registerDriveExtraCommandEffects(): void {
  registerPayloadEffect('drive.nodes.recycle.restore.post', async ({ input }) => {
    const { ids } = inputBody(input) as { ids: number[] };
    await restoreDriveNodes(ids);
    return null;
  });
  registerPayloadEffect('drive.nodes.recycle.purge.post', async ({ input }) => {
    const { ids } = inputBody(input) as { ids: number[] };
    await purgeDriveNodes(ids);
    return null;
  });
  registerPayloadEffect('drive.nodes.recycle.delete', async ({ input }) => {
    const { spaceId } = inputQuery(input) as { spaceId?: number };
    await emptyRecycle(spaceId);
    return null;
  });
  registerPayloadEffect('drive.nodes.copy.post', async ({ input }) =>
    copyDriveNodes(inputBody(input) as Parameters<typeof copyDriveNodes>[0]),
  );
  registerPayloadEffect('drive.nodes.batch.delete', async ({ input }) => {
    const { ids } = inputBody(input) as { ids: number[] };
    await deleteDriveNodes(ids);
    return null;
  });
  registerPayloadEffect('drive.nodes.id.versions.version.restore.post', async ({ input }) => {
    const { id, version } = inputParams(input) as { id: number; version: number };
    return restoreDriveNodeVersion(id, version);
  });
  registerPayloadEffect('drive.nodes.id.versions.version.delete', async ({ input }) => {
    const { id, version } = inputParams(input) as { id: number; version: number };
    await deleteDriveNodeVersion(id, version);
    return null;
  });
  registerPayloadEffect('drive.public.shares.token.save.post', async ({ input, headers }) => {
    const { token } = inputParams(input) as { token: string };
    const session =
      headers.session ?? (typeof inputQuery(input).session === 'string' ? (inputQuery(input).session as string) : '');
    if (!session) throw new HTTPException(401, { message: '缺少外链访问会话' });
    await saveFromDriveShare(token, session, inputBody(input) as Parameters<typeof saveFromDriveShare>[2]);
    return null;
  });
}
