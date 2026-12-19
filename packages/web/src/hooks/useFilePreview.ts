import { useRef, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import { canPreviewFile, fetchManagedFileBlob, isGalleryImageFile, resolveFileMimeType } from '@/utils/file-utils';
import { createDisplayableImageUrl } from '@/utils/image-decode';

/** 预览/下载所需的最小文件形状：ManagedFile 天然满足；素材等业务实体映射这四个字段即可复用预览设施 */
export interface PreviewableFile {
  id: string;
  url: string;
  originalName: string;
  mimeType?: string | null;
}

interface FilePreviewTarget {
  id: string;
  url: string;
  name: string;
  mimeType: string;
}

/**
 * 受保护文件的预览/下载共享逻辑（文件管理页与存储空间浏览器共用）。
 *
 * - 图片：进入图集预览（先加载点击图，其余后台渐进加载，会话号防止过期加载写入）
 * - 可预览的非图片（PDF 等）：打开 FilePreviewModal
 * - 其他类型：拉取 blob 后新窗口打开
 *
 * 与 `<FilePreviewLayer preview={...} />` 配套使用。
 *
 * @param getImageFiles 返回当前列表中的图片文件（点击图片时构建图集用）
 */
export function useFilePreview(getImageFiles: () => PreviewableFile[]) {
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewSrcList, setPreviewSrcList] = useState<string[]>([]);
  const [previewCurrentIndex, setPreviewCurrentIndex] = useState(0);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<FilePreviewTarget | null>(null);
  const [downloadLoadingId, setDownloadLoadingId] = useState<string | null>(null);
  // previewBlobUrlsRef: 与图片列表索引对齐，记录已创建的 blob URL 便于统一释放
  const previewBlobUrlsRef = useRef<string[]>([]);
  // previewSessionRef: 每次新预览会话自增，用于取消过期的后台加载
  const previewSessionRef = useRef(0);

  const cleanupPreviewBlobs = () => {
    previewBlobUrlsRef.current.forEach((url) => globalThis.URL.revokeObjectURL(url));
    previewBlobUrlsRef.current = [];
  };

  const handlePreview = async (file: PreviewableFile) => {
    const resolvedMimeType = resolveFileMimeType(file.mimeType, file.originalName);
    const isImage = isGalleryImageFile(file.mimeType, file.originalName);
    const isPreviewable = canPreviewFile(file.mimeType, file.originalName);

    if (!isPreviewable && !isImage) {
      try {
        const blob = await fetchManagedFileBlob(file.url);
        const objectUrl = globalThis.URL.createObjectURL(blob);
        globalThis.open(objectUrl, '_blank', 'noopener,noreferrer');
        globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(objectUrl), 60_000);
      } catch (error) {
        Toast.error(error instanceof Error ? error.message : '预览文件失败');
      }
      return;
    }

    if (!isImage) {
      setPreviewLoadingId(file.id);
      try {
        setFilePreview({
          id: file.id,
          url: file.url,
          name: file.originalName,
          mimeType: resolvedMimeType ?? 'application/octet-stream',
        });
      } catch (error) {
        Toast.error(error instanceof Error ? error.message : '预览文件失败');
      } finally {
        setPreviewLoadingId(null);
      }
      return;
    }

    const imageFiles = getImageFiles().filter((f) =>
      isGalleryImageFile(f.mimeType, f.originalName),
    );
    const clickedIndex = imageFiles.findIndex((f) => f.id === file.id);

    setPreviewLoadingId(file.id);
    // 未收录图片不在当前已收录图集中：按单图预览处理，避免负索引
    if (clickedIndex < 0) {
      try {
        cleanupPreviewBlobs();
        const blob = await fetchManagedFileBlob(file.url);
        const url = await createDisplayableImageUrl(blob, file.mimeType, file.originalName);
        previewBlobUrlsRef.current = [url];
        setPreviewSrcList([url]);
        setPreviewCurrentIndex(0);
        setPreviewVisible(true);
      } catch (error) {
        Toast.error(error instanceof Error ? error.message : '预览文件失败');
      } finally {
        setPreviewLoadingId(null);
      }
      return;
    }

    // 开启新预览会话
    previewSessionRef.current += 1;
    const mySession = previewSessionRef.current;
    try {
      cleanupPreviewBlobs();
      // 先用空占位初始化，保证数组索引稳定
      const initialUrls = imageFiles.map(() => '');
      previewBlobUrlsRef.current = [...initialUrls];

      // 优先加载被点击的图片 → 立即展示预览
      const clickedFile = imageFiles[clickedIndex];
      const clickedBlob = await fetchManagedFileBlob(clickedFile.url);
      if (previewSessionRef.current !== mySession) return; // 用户在加载完成前已关闭预览
      const clickedUrl = await createDisplayableImageUrl(
        clickedBlob,
        clickedFile.mimeType,
        clickedFile.originalName,
      );
      if (previewSessionRef.current !== mySession) {
        globalThis.URL.revokeObjectURL(clickedUrl);
        return;
      }
      initialUrls[clickedIndex] = clickedUrl;
      previewBlobUrlsRef.current[clickedIndex] = clickedUrl;

      setPreviewSrcList([...initialUrls]);
      setPreviewCurrentIndex(Math.max(0, clickedIndex));
      setPreviewVisible(true);

      // 其余图片后台渐进加载（不阻塞）
      imageFiles.forEach(async (imgFile, i) => {
        if (i === clickedIndex) return;
        try {
          const blob = await fetchManagedFileBlob(imgFile.url);
          if (previewSessionRef.current !== mySession) return;
          const url = await createDisplayableImageUrl(blob, imgFile.mimeType, imgFile.originalName);
          if (previewSessionRef.current !== mySession) {
            globalThis.URL.revokeObjectURL(url);
            return;
          }
          previewBlobUrlsRef.current[i] = url;
          setPreviewSrcList((prev) => {
            const updated = [...prev];
            updated[i] = url;
            return updated;
          });
        } catch { /* 忽略单张失败 */ }
      });
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : '预览图片失败');
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const handleDownload = async (file: PreviewableFile, options?: { url?: string }) => {
    setDownloadLoadingId(file.id);
    try {
      const blob = await fetchManagedFileBlob(options?.url ?? file.url);
      const objectUrl = globalThis.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = file.originalName;
      link.click();
      globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(objectUrl), 60_000);
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : '下载文件失败');
    } finally {
      setDownloadLoadingId(null);
    }
  };

  /** 关闭图集预览：使在途后台加载失效并释放 blob URL */
  const closeImagePreview = () => {
    previewSessionRef.current += 1;
    setPreviewVisible(false);
    cleanupPreviewBlobs();
    setPreviewSrcList([]);
  };

  const closeFilePreview = () => setFilePreview(null);

  /** 数据源切换时强制关闭预览（不清空图集列表，与原行为一致） */
  const resetPreview = () => {
    setFilePreview(null);
    setPreviewVisible(false);
    previewSessionRef.current += 1;
  };

  return {
    previewVisible,
    previewSrcList,
    previewCurrentIndex,
    setPreviewCurrentIndex,
    previewLoadingId,
    downloadLoadingId,
    filePreview,
    handlePreview,
    handleDownload,
    closeImagePreview,
    closeFilePreview,
    resetPreview,
  };
}

export type FilePreviewController = ReturnType<typeof useFilePreview>;
