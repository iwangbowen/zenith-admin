// oxlint-disable-next-line no-restricted-imports -- H5 保留：手写 useQuery / useMutation 的理由见本文件对应 hook 的注释；queryKey 仍由 contractKey 生成
import { keepPreviousData, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { OutputOf, QueryOf } from '@zenith/shared/core';
import {
  fileAuditContract,
  fileContract,
  UPLOAD_CHUNK_MIN_BYTES,
  type FileAccessPurpose,
  type FileAccessUrl,
  type ManagedFileAudit,
} from '@zenith/shared/platform';
import { api, contractKey, createResourceQueries, urlOf, useApiQuery } from '@/lib/contract-query';
import { unwrap } from '@/lib/query';
import { request } from '@/utils/request';
import { directMultipartUpload } from '@/utils/direct-multipart-upload';
import { formDataWithFile, uploadManagedFileAuto } from '@/utils/managed-file-upload';
import { useMySettings } from './settings-projections';

export type FileListParams = QueryOf<typeof fileContract.list>;
export type FileAuditListParams = QueryOf<typeof fileAuditContract.list>;

/**
 * 分片上传阈值（字节）：来自运行时设置 files.chunkThresholdMb，超过即走分片 + 断点续传。
 * 服务端对简单上传按同一设置校验，两端不会漂移；设置尚未加载时暂按最小分片大小判定（与设置默认值一致）。
 */
export function useChunkUploadThreshold(): number {
  const files = useMySettings().data?.files;
  return files ? files.chunkThresholdMb * 1024 * 1024 : UPLOAD_CHUNK_MIN_BYTES;
}

/** 托管文件只有列表 / 详情 / 删除走标准资源形态；上传为 multipart，见下方专用 hooks */
export const {
  keys: fileKeys,
  useList: useFileList,
  useDetail: useFileDetail,
  useDelete: useDeleteFiles,
} = createResourceQueries(fileContract, {
  // 统计面板与目录浏览都按文件表汇总，删除后一并失效
  onDeleted: (qc, ids) => {
    void qc.invalidateQueries({ queryKey: contractKey(fileContract.stats) });
    void qc.invalidateQueries({ queryKey: contractKey(fileContract.browse) });
    void qc.invalidateQueries({ queryKey: contractKey(fileAuditContract.list) });
    for (const id of ids) qc.removeQueries({ queryKey: contractKey(fileAuditContract.detail, { params: { id } }) });
  },
});

export function useFileStats() {
  return useApiQuery(fileContract.stats);
}

/** 统一文件列表的受控审计数据源：按当前账号权限与租户视角返回 public + restricted */
export function useFileAuditList(query: FileAuditListParams, enabled = true) {
  return useApiQuery(fileAuditContract.list, { query }, { enabled, placeholderData: keepPreviousData });
}

/** 受控文件审计详情 */
export function useFileAuditDetail(id: string | undefined, enabled = true) {
  return useApiQuery<typeof fileAuditContract.detail, ManagedFileAudit>(
    fileAuditContract.detail,
    { params: { id: id ?? '' } },
    { enabled: enabled && !!id },
  );
}

/**
 * 解析文件访问直链（presigned 每次签发新鲜 URL，故为普通函数而非 useQuery，禁止进缓存）。
 * purpose=download 时云直链会附带 attachment disposition。
 * silent：失败由调用方降级处理（fetchManagedFileBlob 回退代理），不弹全局错误 toast。
 */
export function getFileAccessUrl(id: string, purpose?: FileAccessPurpose): Promise<FileAccessUrl> {
  return api(fileContract.accessUrl, { params: { id }, query: { purpose } }, { silent: true });
}

interface UploadVariables {
  formData: FormData;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  visibility?: 'public' | 'restricted';
}

/** 多文件上传（进入文件管理列表）；带上传进度，故走 XHR 表单通道而非 api()（H5：带进度回调的上传）。
 * 新文件进入列表、统计面板与目录浏览（按文件表汇总），三者一并回源；详情缓存与本次无关 */
export function useUploadFile(runtime: { allowDirect?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ formData, onProgress, signal, visibility }: UploadVariables) => {
      if (visibility) formData.append('visibility', visibility);
      const files = formData.getAll('file').filter((value): value is File => value instanceof File);
      const proxy = (file?: File) =>
        request
          .postForm<OutputOf<typeof fileContract.upload>>(
            urlOf(fileContract.upload),
            file ? formDataWithFile(file, formData) : formData,
            { onProgress, signal },
          )
          .then(unwrap);
      if (visibility === 'restricted' || runtime.allowDirect === false || files.length === 0) {
        return proxy();
      }
      const uploaded = await Promise.all(
        files.map((file) =>
          uploadManagedFileAuto(file, {
            onProgress,
            signal,
            allowDirect: runtime.allowDirect,
            proxy: async () => {
              const list = await proxy(file);
              const first = list[0];
              if (!first) throw new Error('上传失败');
              return first;
            },
          }),
        ),
      );
      return uploaded;
    },
    onSuccess: () => invalidateAfterFilesAdded(qc),
  });
}

/** 新增托管文件后的失效面：列表、统计面板与目录浏览都按文件表汇总（页面上传队列完成后同样调用） */
export function invalidateAfterFilesAdded(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: fileKeys.lists });
  void qc.invalidateQueries({ queryKey: contractKey(fileContract.stats) });
  void qc.invalidateQueries({ queryKey: contractKey(fileContract.browse) });
  void qc.invalidateQueries({ queryKey: contractKey(fileAuditContract.list) });
}

interface DirectUploadVariables {
  file: File;
  contentHash?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  storageConfigId?: number;
  /** 失败后释放直传会话；文件列表会回退服务端中转 */
  abortOnFailure?: boolean;
}

/** 文件列表直传：每次主动上传生成独立文件记录，断点续传继续复用未完成的会话。 */
export function useDirectUploadFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      file,
      contentHash,
      onProgress,
      signal,
      storageConfigId,
      abortOnFailure,
    }: DirectUploadVariables) => {
      if (import.meta.env.VITE_DEMO_MODE === 'true') {
        const formData = new FormData();
        formData.append('file', file);
        const uploaded = await request
          .postForm<OutputOf<typeof fileContract.upload>>(urlOf(fileContract.upload), formData, { onProgress, signal })
          .then(unwrap);
        return uploaded[0];
      }
      return directMultipartUpload({ file, contentHash, storageConfigId, onProgress, signal, abortOnFailure });
    },
    onSuccess: () => invalidateAfterFilesAdded(qc),
  });
}

/**
 * 单文件直传——聊天附件、工作流补偿附件、头像等共用。
 * 与 useUploadFile 的区别：不进文件管理列表，故不失效 fileKeys（H5：带进度回调的上传）。
 */
export function useUploadOneFile() {
  return useMutation({
    mutationFn: async ({ formData, onProgress, signal, visibility }: UploadVariables) => {
      const file = formData.get('file');
      const proxy = () =>
        request
          .postForm<OutputOf<typeof fileContract.uploadOne>>(urlOf(fileContract.uploadOne), formData, {
            onProgress,
            signal,
            silent: true,
          })
          .then(unwrap);
      if (visibility === 'restricted' || !(file instanceof File)) return proxy();
      return uploadManagedFileAuto(file, { onProgress, signal, proxy });
    },
  });
}
