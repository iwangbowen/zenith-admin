import {
  FILE_DIRECT_UPLOAD_SUPPORT,
  fileContract,
  fileStorageConfigContract,
  type FileStorageConfig,
  type FileUploadDuplicatePolicy,
  type ManagedFile,
} from '@zenith/shared/platform';
import { settingsProjectionContract } from '@zenith/shared/settings/projections';
import { api, apiQueryOptions } from '@/lib/contract-query';
import { LOOKUP_STALE_TIME, queryClient } from '@/lib/query';
import { loadTracker } from '@/lib/tracker-boot';
import { directMultipartUpload } from './direct-multipart-upload';
import { hashFileSha256 } from './file-hash';

export function findReusableUpload(
  file: File,
  contentHash: string,
  options: { storageConfigId?: number; duplicatePolicy?: FileUploadDuplicatePolicy; signal?: AbortSignal },
) {
  const { storageConfigId, duplicatePolicy, signal } = options;
  return api(
    fileContract.quickUpload,
    {
      body: { fileName: file.name, fileSize: file.size, contentHash, storageConfigId, duplicatePolicy },
    },
    { signal, silent: true },
  );
}

export interface ManagedFileAutoUploadOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  storageConfigId?: number;
  /** 文件列表的服务端中转降级必须显式关闭，避免直传失败后再次进入直传。 */
  allowDirect?: boolean;
  /** 调用方自己的表单上传通道，通常用于保留业务字段 / 自定义上传接口。 */
  proxy: () => Promise<ManagedFile>;
}

/**
 * 通用上传返回可供附件关联的文件记录，包含系统允许复用的已有文件。
 */
export async function uploadManagedFileAuto(file: File, options: ManagedFileAutoUploadOptions): Promise<ManagedFile> {
  const { signal, storageConfigId, onProgress } = options;
  let config: FileStorageConfig | null = null;
  try {
    const settings = await queryClient
      .fetchQuery(
        apiQueryOptions(settingsProjectionContract.me, undefined, {
          staleTime: LOOKUP_STALE_TIME,
          requestOptions: { silent: true },
        }),
      )
      .catch(() => undefined);
    let contentHash: string | undefined;
    if (settings?.files.uploadDuplicatePolicy === 'skip') {
      contentHash = await hashFileSha256(file, signal);
      const existing = await findReusableUpload(file, contentHash, { storageConfigId, signal });
      if (existing) {
        onProgress?.(100);
        return existing;
      }
    }
    if (import.meta.env.VITE_DEMO_MODE !== 'true' && options.allowDirect !== false) {
      config = await api(fileStorageConfigContract.defaultConfig, undefined, { silent: true });
      if (config?.uploadMode === 'browser-direct' && FILE_DIRECT_UPLOAD_SUPPORT[config.provider]) {
        return await directMultipartUpload({
          file,
          storageConfigId: storageConfigId ?? config.id,
          contentHash,
          onProgress,
          signal,
          abortOnFailure: true,
        });
      }
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    if (config) {
      const provider = config.provider;
      void loadTracker()
        .then(({ trackEvent }) => {
          trackEvent('file_direct_upload_fallback', { provider, size: file.size });
        })
        .catch(() => {});
    }
  }
  signal?.throwIfAborted();
  return options.proxy();
}

/** 把 File 构造为通用 upload / upload-one 的 FormData，可保留调用方附加字段。 */
export function formDataWithFile(file: File, extra?: FormData): FormData {
  const formData = new FormData();
  for (const [key, value] of extra?.entries() ?? []) {
    if (key !== 'file') formData.append(key, value);
  }
  formData.append('file', file);
  return formData;
}
