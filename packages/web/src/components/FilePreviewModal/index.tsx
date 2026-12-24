import { useState, useEffect, useCallback, lazy, Suspense, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Button, Modal, Toast, AudioPlayer, VideoPlayer, Typography } from '@douyinfe/semi-ui';
import { X } from 'lucide-react';
import { fileContract } from '@zenith/shared/platform';
import { contractKey } from '@/lib/contract-query';
import { useThemeController } from '@/providers/theme-controller';
import {
  fetchManagedFileBlob,
  resolveFileMimeType,
  isSpreadsheetFile,
  isWordFile,
  isPresentationFile,
  isOfdFile,
  isEmailFile,
  isMindMapFile,
  isDrawingFile,
  isDataAssetFile,
  isGeoFile,
  isMarkdownFile,
  isPlainTextFile,
  isArchiveFile,
  isJsonFile,
  isSvgFile,
  isCodeFile,
  getFileTypeIcon,
} from '@/utils/file-utils';
import AppModal from '@/components/AppModal';
import type { CSSProperties, ReactNode } from 'react';
import PageLoading from '@/components/PageLoading';
import './filePreview.css';

// @embedpdf 引擎 ~1MB，懒加载，避免经 FileAttachment 链进入首屏
const PDFPreviewPanel = lazy(() =>
  import('@/components/PDFPreviewPanel').then((m) => ({ default: m.PDFPreviewPanel })),
);
// File Viewer 重型渲染器懒加载，避免影响首屏
const FileViewerPreviewPanel = lazy(() => import('@/components/FileViewerPreviewPanel'));
// react-markdown 懒加载
const MarkdownPreviewPanel = lazy(() => import('@/components/MarkdownPreviewPanel'));
// Semi JsonViewer 懒加载
const JsonPreviewPanel = lazy(() => import('@/components/JsonPreviewPanel'));
// Monaco Editor 懒加载（代码/纯文本文件预览）
const MonacoPreviewPanel = lazy(() => import('@/components/MonacoPreviewPanel'));

interface FilePreviewModalProps {
  fileUrl: string;
  fileName?: string;
  mimeType?: string | null;
  visible: boolean;
  onClose: () => void;
  /** 遇到不支持预览的格式时触发，不传则组件内部静默关闭 */
  onFallback?: (fileUrl: string, fileName: string, mimeType: string) => void;
  /** 展示壳：PC 居中弹窗、移动端全屏预览，或与页面并列的侧边栏预览窗格 */
  presentation?: 'modal' | 'fullscreen' | 'sidebar';
  /** 侧边栏多页签模式：标题栏由外部 TabBar 承担，隐藏预览面板自带标题栏 */
  hideSidebarHeader?: boolean;
  style?: CSSProperties;
}

type PreviewKind =
  | 'spreadsheet'
  | 'word'
  | 'presentation'
  | 'ofd'
  | 'email'
  | 'mindmap'
  | 'drawing'
  | 'dataAsset'
  | 'geo'
  | 'archive'
  | 'markdown'
  | 'plainText'
  | 'json'
  | 'svg'
  | 'code'
  | 'pdf'
  | 'audio'
  | 'video';

type PreviewData =
  | {
      kind:
        | 'spreadsheet'
        | 'word'
        | 'presentation'
        | 'ofd'
        | 'email'
        | 'mindmap'
        | 'drawing'
        | 'dataAsset'
        | 'geo'
        | 'archive';
      file: File;
    }
  | { kind: 'markdown'; text: string }
  | { kind: 'plainText'; text: string }
  | { kind: 'json'; text: string }
  | { kind: 'svg'; url: string }
  | { kind: 'code'; text: string }
  | { kind: 'pdf'; file: File }
  | { kind: 'audio'; url: string }
  | { kind: 'video'; url: string };

function revokePreviewUrl(data: PreviewData | undefined) {
  if (data?.kind === 'audio' || data?.kind === 'video' || data?.kind === 'svg') {
    URL.revokeObjectURL(data.url);
  }
}

/** 懒加载预览面板的统一弹窗外壳：AppModal + Suspense 加载兜底（各分支仅宽高不同） */
function PreviewModalShell({
  title,
  onCancel,
  fullscreen,
  onToggleFullscreen,
  presentation = 'modal',
  width,
  viewportHeight,
  children,
}: Readonly<{
  title: ReactNode;
  onCancel: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  presentation?: 'modal' | 'fullscreen';
  width: string;
  /** 非全屏时弹窗高度基准（如 '90vh'） */
  viewportHeight: string;
  children: ReactNode;
}>) {
  return (
    <AppModal
      visible
      onCancel={onCancel}
      title={title}
      footer={null}
      fullscreen={presentation === 'fullscreen' || fullscreen}
      fullscreenable={presentation !== 'fullscreen'}
      onToggleFullscreen={onToggleFullscreen}
      width={width}
      centered
      bodyStyle={{
        padding: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        height: presentation === 'fullscreen' || fullscreen ? 'calc(100vh - 40px)' : `calc(${viewportHeight} - 40px)`,
      }}
      keepDOM={false}
    >
      <Suspense
        fallback={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
            <PageLoading inline label="加载预览组件" />
          </div>
        }
      >
        {children}
      </Suspense>
    </AppModal>
  );
}

/** 侧边栏预览外壳：标题栏与页面并列，不遮挡主内容（非 PDF 预览使用；PDF 自带标题栏） */
function PreviewSidebarShell({
  title,
  onClose,
  hideHeader = false,
  children,
}: Readonly<{
  title: ReactNode;
  onClose: () => void;
  hideHeader?: boolean;
  children: ReactNode;
}>) {
  return (
    <div className="file-preview-sidebar">
      {!hideHeader && (
        <div className="file-preview-sidebar__header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>{title}</div>
          <Button
            theme="borderless"
            size="small"
            icon={<X size={14} />}
            style={{ flexShrink: 0, color: 'var(--semi-color-text-2)' }}
            onClick={onClose}
            aria-label="关闭预览"
          />
        </div>
      )}
      <div className="file-preview-sidebar__body">
        <Suspense
          fallback={
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
              <PageLoading inline />
            </div>
          }
        >
          {children}
        </Suspense>
      </div>
    </div>
  );
}

export default function FilePreviewModal({
  fileUrl,
  fileName = '文件',
  mimeType,
  visible,
  onClose,
  onFallback,
  presentation = 'modal',
  hideSidebarHeader = false,
}: Readonly<FilePreviewModalProps>) {
  const [fullscreen, setFullscreen] = useState(false);
  const toggleFullscreen = useCallback(() => {
    setFullscreen((f) => !f);
  }, []);
  const { isDark } = useThemeController();
  const resolvedMimeType = useMemo(() => resolveFileMimeType(mimeType, fileName), [fileName, mimeType]);

  const previewKind = useMemo<PreviewKind | 'unsupported' | 'image' | null>(() => {
    if (!resolvedMimeType) return null;
    const isImage = resolvedMimeType.startsWith('image/');
    const tsExtPattern = /\.(ts|tsx)$/i;
    const isMpegTsAsCode = resolvedMimeType === 'video/mp2t' && tsExtPattern.test(fileName);
    if (isSpreadsheetFile(resolvedMimeType)) return 'spreadsheet';
    if (isWordFile(resolvedMimeType)) return 'word';
    if (isPresentationFile(resolvedMimeType)) return 'presentation';
    if (isOfdFile(resolvedMimeType)) return 'ofd';
    if (isEmailFile(resolvedMimeType)) return 'email';
    if (isMindMapFile(resolvedMimeType)) return 'mindmap';
    if (isDrawingFile(resolvedMimeType)) return 'drawing';
    // 必须早于下方的 image/* 判定：PSD 的规范 MIME 是 image/vnd.adobe.photoshop
    if (isDataAssetFile(resolvedMimeType)) return 'dataAsset';
    if (isGeoFile(resolvedMimeType)) return 'geo';
    if (isMarkdownFile(resolvedMimeType)) return 'markdown';
    if (isPlainTextFile(resolvedMimeType)) return 'plainText';
    if (isArchiveFile(resolvedMimeType)) return 'archive';
    if (isJsonFile(resolvedMimeType)) return 'json';
    if (isSvgFile(resolvedMimeType)) return 'svg';
    if (isCodeFile(resolvedMimeType) || isMpegTsAsCode) return 'code';
    if (resolvedMimeType === 'application/pdf') return 'pdf';
    if (resolvedMimeType.startsWith('audio/')) return 'audio';
    if (resolvedMimeType.startsWith('video/') && !isMpegTsAsCode) return 'video';
    if (isImage) return 'image';
    return 'unsupported';
  }, [fileName, resolvedMimeType]);

  // 非契约 blob 通道（任意文件地址经 fetchManagedFileBlob 取二进制并按类型加工），保留手写 useQuery，key 取文件内容契约 key 追加预览段
  const previewQuery = useQuery({
    queryKey: [
      ...contractKey(fileContract.content),
      'preview',
      visible,
      fileUrl,
      fileName,
      resolvedMimeType,
      previewKind,
    ],
    queryFn: async (): Promise<PreviewData> => {
      const blob = await fetchManagedFileBlob(fileUrl);
      if (
        previewKind === 'spreadsheet' ||
        previewKind === 'word' ||
        previewKind === 'presentation' ||
        previewKind === 'ofd' ||
        previewKind === 'email' ||
        previewKind === 'mindmap' ||
        previewKind === 'drawing' ||
        previewKind === 'dataAsset' ||
        previewKind === 'geo' ||
        previewKind === 'archive'
      ) {
        return {
          kind: previewKind,
          file: new File([blob], fileName, { type: resolvedMimeType || blob.type }),
        };
      }
      if (previewKind === 'markdown') return { kind: 'markdown', text: await blob.text() };
      if (previewKind === 'plainText') return { kind: 'plainText', text: await blob.text() };
      if (previewKind === 'json') return { kind: 'json', text: await blob.text() };
      if (previewKind === 'svg') return { kind: 'svg', url: URL.createObjectURL(blob) };
      if (previewKind === 'code') return { kind: 'code', text: await blob.text() };
      if (previewKind === 'pdf') return { kind: 'pdf', file: new File([blob], fileName, { type: 'application/pdf' }) };
      if (previewKind === 'audio') return { kind: 'audio', url: URL.createObjectURL(blob) };
      if (previewKind === 'video') return { kind: 'video', url: URL.createObjectURL(blob) };
      throw new Error('文件加载失败');
    },
    enabled: visible && !!previewKind && previewKind !== 'unsupported' && previewKind !== 'image',
    staleTime: 0,
    gcTime: 0,
  });
  const previewData = previewQuery.data;

  useEffect(() => {
    return () => revokePreviewUrl(previewData);
  }, [previewData]);

  useEffect(() => {
    if (!visible) {
      setFullscreen(false);
      return;
    }
    if (!resolvedMimeType) {
      onClose();
      return;
    }
    if (previewKind === 'unsupported') {
      onFallback?.(fileUrl, fileName, resolvedMimeType);
      onClose();
      return;
    }
    if (previewKind === 'image') {
      onClose();
    }
  }, [fileName, fileUrl, onClose, onFallback, previewKind, resolvedMimeType, visible]);

  useEffect(() => {
    if (previewQuery.error) {
      Toast.error(previewQuery.error instanceof Error ? previewQuery.error.message : '文件加载失败');
      onClose();
    }
  }, [onClose, previewQuery.error]);

  const handleClose = () => {
    onClose();
  };
  const isSidebar = presentation === 'sidebar';

  /**
   * 预览标题：文件类型图标 + 文件名。
   * 由 AppModal 的 title prop 或侧边栏标题栏承载，统一在顶部展示。
   * PDF 除外（PDFPreviewPanel 有自己的完整标题栏，不使用外壳）。
   */
  const previewTitle: ReactNode = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      {getFileTypeIcon(mimeType, 15, fileName)}
      <Typography.Text ellipsis={{ showTooltip: true }} style={{ fontSize: 13, fontWeight: 500, minWidth: 0 }}>
        {fileName}
      </Typography.Text>
    </div>
  );

  const renderSidebarShell = (content: ReactNode) => (
    <PreviewSidebarShell title={previewTitle} onClose={handleClose} hideHeader={hideSidebarHeader}>
      {content}
    </PreviewSidebarShell>
  );

  const renderPreviewShell = (content: ReactNode, width: string, viewportHeight: string) => {
    if (isSidebar) return renderSidebarShell(content);
    return (
      <PreviewModalShell
        title={previewTitle}
        onCancel={handleClose}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        presentation={presentation === 'fullscreen' ? 'fullscreen' : 'modal'}
        width={width}
        viewportHeight={viewportHeight}
      >
        {content}
      </PreviewModalShell>
    );
  };

  if (!visible) return null;

  if (previewQuery.isLoading) {
    if (isSidebar) {
      return renderSidebarShell(
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
          <PageLoading inline label="加载中" />
        </div>,
      );
    }
    return (
      <AppModal
        visible
        onCancel={handleClose}
        title={previewTitle}
        footer={null}
        fullscreen={presentation === 'fullscreen'}
        fullscreenable={false}
        centered
        keepDOM={false}
        bodyStyle={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 40,
          height: presentation === 'fullscreen' ? '100vh' : undefined,
        }}
      >
        <PageLoading inline label="加载中" />
      </AppModal>
    );
  }

  if (previewData?.kind === 'pdf') {
    if (isSidebar) {
      return (
        <Suspense
          fallback={
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
              <PageLoading inline />
            </div>
          }
        >
          <PDFPreviewPanel
            file={previewData.file}
            onClose={handleClose}
            showHeader={!hideSidebarHeader}
            style={{ width: '100%', height: '100%', borderLeft: 'none' }}
          />
        </Suspense>
      );
    }
    return (
      <Modal
        visible
        onCancel={handleClose}
        title={null}
        footer={null}
        fullScreen={presentation === 'fullscreen' || fullscreen}
        width={presentation === 'fullscreen' ? '100vw' : 'min(1100px, 92vw)'}
        centered
        bodyStyle={{
          padding: 0,
          display: 'flex',
          overflow: 'hidden',
          height: presentation === 'fullscreen' || fullscreen ? '100vh' : '88vh',
        }}
        closable={false}
        keepDOM={false}
      >
        <Suspense
          fallback={
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
              <PageLoading inline />
            </div>
          }
        >
          <PDFPreviewPanel
            file={previewData.file}
            onClose={handleClose}
            fullscreen={fullscreen}
            onToggleFullscreen={toggleFullscreen}
            style={{ width: '100%', borderLeft: 'none' }}
          />
        </Suspense>
      </Modal>
    );
  }

  if (
    previewData?.kind === 'spreadsheet' ||
    previewData?.kind === 'word' ||
    previewData?.kind === 'presentation' ||
    previewData?.kind === 'ofd' ||
    previewData?.kind === 'email' ||
    previewData?.kind === 'mindmap' ||
    previewData?.kind === 'drawing' ||
    previewData?.kind === 'dataAsset' ||
    previewData?.kind === 'geo' ||
    previewData?.kind === 'archive'
  ) {
    const isPresentation = previewData.kind === 'presentation';
    const isWide =
      previewData.kind === 'spreadsheet' ||
      previewData.kind === 'archive' ||
      previewData.kind === 'email' ||
      previewData.kind === 'mindmap' ||
      previewData.kind === 'drawing' ||
      previewData.kind === 'dataAsset' ||
      previewData.kind === 'geo' ||
      isPresentation;
    return renderPreviewShell(
      <FileViewerPreviewPanel file={previewData.file} style={{ flex: 1 }} />,
      isWide ? 'min(1200px, 94vw)' : 'min(960px, 92vw)',
      '90vh',
    );
  }

  if (previewData?.kind === 'markdown') {
    const isRawText = previewData.text.startsWith('\u0000PLAINTEXT\u0000');
    const displayContent = isRawText ? previewData.text.slice('\u0000PLAINTEXT\u0000'.length) : previewData.text;
    return renderPreviewShell(
      <MarkdownPreviewPanel content={displayContent} rawText={isRawText} style={{ flex: 1, minHeight: 0 }} />,
      'min(900px, 92vw)',
      '90vh',
    );
  }

  if (previewData?.kind === 'json') {
    return renderPreviewShell(
      <JsonPreviewPanel content={previewData.text} style={{ flex: 1, minHeight: 0 }} />,
      'min(900px, 92vw)',
      '88vh',
    );
  }

  if (previewData?.kind === 'code' || previewData?.kind === 'plainText') {
    return renderPreviewShell(
      <MonacoPreviewPanel content={previewData.text} fileName={fileName} style={{ flex: 1, minHeight: 0 }} />,
      'min(1100px, 92vw)',
      '90vh',
    );
  }

  if (previewData?.kind === 'svg') {
    const svgContent = (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
        }}
      >
        <img
          src={previewData.url}
          alt={fileName}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        />
      </div>
    );
    if (isSidebar) return renderSidebarShell(svgContent);
    return (
      <AppModal
        visible
        onCancel={handleClose}
        title={previewTitle}
        footer={null}
        fullscreen={presentation === 'fullscreen' || fullscreen}
        fullscreenable={presentation !== 'fullscreen'}
        onToggleFullscreen={toggleFullscreen}
        width={presentation === 'fullscreen' ? '100vw' : 'min(900px, 92vw)'}
        centered
        bodyStyle={{
          padding: 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'auto',
          height: presentation === 'fullscreen' || fullscreen ? 'calc(100vh - 40px)' : 'calc(80vh - 40px)',
        }}
        keepDOM={false}
      >
        <img
          src={previewData.url}
          alt={fileName}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        />
      </AppModal>
    );
  }

  if (previewData?.kind === 'audio') {
    // 音频固定在页面底部以播放条形式呈现，避免在窄弹窗内控件（播放键）被裁切
    return createPortal(
      <div className="zenith-audio-dock" role="region" aria-label="音频播放器">
        <div className="zenith-audio-dock__inner">
          <div className="zenith-audio-dock__player">
            <AudioPlayer
              className="zenith-audio-preview"
              audioUrl={{ src: previewData.url, title: fileName }}
              theme={isDark ? 'dark' : 'light'}
              autoPlay
              style={{ width: '100%' }}
            />
          </div>
          <button type="button" className="zenith-audio-dock__close" onClick={handleClose} aria-label="关闭音频播放器">
            <X size={18} />
          </button>
        </div>
      </div>,
      document.body,
    );
  }

  if (previewData?.kind === 'video') {
    return (
      <AppModal
        visible
        onCancel={handleClose}
        title={previewTitle}
        footer={null}
        fullscreen={presentation === 'fullscreen'}
        fullscreenable={false}
        width={presentation === 'fullscreen' ? '100vw' : 'min(960px, 92vw)'}
        centered
        bodyStyle={{ padding: 0, overflow: 'hidden', borderRadius: 'var(--semi-border-radius-medium)' }}
        keepDOM={false}
      >
        <VideoPlayer
          src={previewData.url}
          theme={isDark ? 'dark' : 'light'}
          width="100%"
          autoPlay={false}
          muted={false}
          volume={100}
          clickToPlay={true}
          defaultPlaybackRate={1}
          playbackRateList={[
            { label: '0.5x', value: 0.5 },
            { label: '1x', value: 1 },
            { label: '1.5x', value: 1.5 },
            { label: '2x', value: 2 },
          ]}
          style={{ borderRadius: 'var(--semi-border-radius-medium)' }}
        />
      </AppModal>
    );
  }

  return null;
}
