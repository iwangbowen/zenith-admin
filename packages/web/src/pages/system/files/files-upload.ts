import type { Dispatch, SetStateAction } from 'react';
import { fetchManagedFileBlob } from '@/utils/file-utils';
import { chunkedUpload } from '@/utils/chunked-upload';
import { findReusableUpload } from '@/utils/managed-file-upload';
import { hashFileSha256 } from '@/utils/file-hash';

export interface UploadItem {
  uid: string;
  name: string;
  size: number;
  progress: number;
  status: 'pending' | 'hashing' | 'uploading' | 'success' | 'skipped' | 'error' | 'cancelled';
  errorMsg?: string;
}

const UPLOAD_ACTIVE_STATUSES: ReadonlyArray<UploadItem['status']> = ['pending', 'hashing', 'uploading'];
export const isUploadFinished = (item: UploadItem) => !UPLOAD_ACTIVE_STATUSES.includes(item.status);

export async function uploadSingleFile(
  file: File,
  uid: string,
  signal: AbortSignal,
  chunkThreshold: number,
  uploadMode: 'server-proxy' | 'browser-direct',
  directUpload: (
    file: File,
    onProgress: (percent: number) => void,
    signal: AbortSignal,
    contentHash?: string,
  ) => Promise<unknown>,
  setItems: Dispatch<SetStateAction<UploadItem[]>>,
  uploadFile: (formData: FormData, onProgress: (percent: number) => void, signal: AbortSignal) => Promise<unknown>,
  skipDuplicates?: { storageConfigId: number; uploads: Map<string, Promise<boolean>> },
) {
  const updateItem = (updater: (item: UploadItem) => UploadItem) =>
    setItems((prev) => prev.map((item) => (item.uid === uid ? updater(item) : item)));
  const onProgress = (percent: number) => updateItem((item) => ({ ...item, progress: percent }));
  const upload = async (contentHash?: string) => {
    signal.throwIfAborted();
    updateItem((item) => ({ ...item, status: 'uploading' }));
    if (uploadMode === 'browser-direct') {
      try {
        await directUpload(file, onProgress, signal, contentHash);
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        onProgress(0);
      }
    }
    // 超过运行时设置的阈值走分片上传 + 断点续传
    if (file.size > chunkThreshold) {
      await chunkedUpload(file, { signal, onProgress });
      return;
    }
    const formData = new FormData();
    formData.append('file', file);
    await uploadFile(formData, onProgress, signal);
  };
  try {
    let status: 'success' | 'skipped' = 'success';
    if (skipDuplicates) {
      updateItem((item) => ({ ...item, status: 'hashing' }));
      const contentHash = await hashFileSha256(file, signal);
      const key = JSON.stringify([file.name, contentHash]);
      const previous = skipDuplicates.uploads.get(key);
      const task = (async () => {
        const alreadyUploaded = await previous;
        signal.throwIfAborted();
        if (
          alreadyUploaded ||
          (await findReusableUpload(file, contentHash, {
            duplicatePolicy: 'skip',
            storageConfigId: skipDuplicates.storageConfigId,
            signal,
          }))
        ) {
          return 'skipped' as const;
        }
        await upload(contentHash);
        return 'success' as const;
      })();
      skipDuplicates.uploads.set(
        key,
        task.then(
          () => true,
          () => false,
        ),
      );
      status = await task;
    } else await upload();
    updateItem((item) => ({ ...item, progress: 100, status }));
  } catch (error) {
    updateItem((item) =>
      signal.aborted
        ? { ...item, status: 'cancelled' }
        : { ...item, status: 'error', errorMsg: error instanceof Error ? error.message : '上传失败' },
    );
  }
}

/** 加载图片并返回其分辨率，失败时返回 null；优先用 directUrl 直挂（免 blob fetch/CORS） */
export async function loadImageResolution(file: {
  url: string;
  directUrl?: string | null;
}): Promise<{ width: number; height: number } | null> {
  try {
    let src: string;
    const external = file.directUrl ?? (/^https?:\/\//.test(file.url) ? file.url : null);
    if (external) {
      src = external;
    } else {
      const blob = await fetchManagedFileBlob(file.url);
      src = URL.createObjectURL(blob);
    }
    return await new Promise((resolve) => {
      const img = new Image();
      const cleanup = () => {
        if (!external) URL.revokeObjectURL(src);
      };
      img.onload = () => {
        cleanup();
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        cleanup();
        resolve(null);
      };
      img.src = src;
    });
  } catch {
    return null;
  }
}
