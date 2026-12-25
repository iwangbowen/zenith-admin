import { batchDeleteFiles, deleteManagedFile } from '../files/files.service';
import { removeStorageObject, removeStorageObjects } from '../files/storage-browse.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerFilesExtraCommandEffects(): void {
  registerPayloadEffect('files.browse.storage.object.delete', async ({ input }) => {
    await removeStorageObject(inputBody(input) as unknown as Parameters<typeof removeStorageObject>[0]);
    return null;
  });
  registerPayloadEffect('files.browse.storage.batch.delete', async ({ input }) =>
    removeStorageObjects(inputBody(input) as unknown as Parameters<typeof removeStorageObjects>[0]),
  );
  registerPayloadEffect('files.batch.delete', async ({ input }) => {
    const { ids } = inputBody(input) as { ids: string[] };
    await batchDeleteFiles(ids);
    return null;
  });
  registerPayloadEffect('files.id.delete', async ({ input }) => {
    const { id } = inputParams(input) as { id: string };
    await deleteManagedFile(String(id));
    return null;
  });
}
