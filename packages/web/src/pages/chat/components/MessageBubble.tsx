import { useState, useEffect, useCallback, useRef, memo } from 'react';
import { Button, Toast, Tooltip, Dropdown, Typography, Popconfirm } from '@douyinfe/semi-ui';
import {
  CornerDownLeft,
  RotateCcw,
  Copy,
  Bookmark,
  Pin,
  Trash2,
  Forward,
  CheckSquare,
  Square,
  Download,
  Pencil,
  Check,
  X as XIcon,
  BadgeCheck,
  SmilePlus,
} from 'lucide-react';
import { formatDateTime } from '@/utils/date';
import { downloadBlob } from '@/utils/download';
import { canWriteClipboardItems, copyText, copyTextWithToast } from '@/utils/clipboard';
import type { ChatMessage, ChatMessageExtra, ChatCardAction } from '@zenith/shared/chat';
import { getAssetMeta } from '../utils';
import { UserAvatar } from '@/components/UserAvatar';
import { CursorContextDropdown } from '@/components/CursorContextDropdown';
import { MessageContent } from './MessageContent';
import type { MessageReadReceipt } from '../types';

const { Text } = Typography;

// 将图片 URL 转为 PNG Blob
function imageToPngBlob(src: string): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('canvas unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
    };
    img.onerror = () => reject(new Error('image load failed'));
    img.src = src;
  });
}

/**
 * 单条消息气泡。ChatPage 每次输入都会整页重渲染,memo 配合父层稳定的
 * handler/readReceipt 身份,让未变化的气泡在高频渲染下直接跳过。
 */
export const MessageBubble = memo(function MessageBubble({
  msg,
  isSelf,
  onReply,
  onRecall,
  onOpenImage,
  shouldShowTime,
  getReplyMessage,
  onScrollToMessage,
  onToggleFavorite,
  onTogglePin,
  onEditRecalled,
  recalledDraft,
  multiSelectMode,
  isSelected,
  onToggleSelect,
  onForwardSingle,
  onOpenForwardView,
  onDeleteMessage,
  onReaction,
  onPickReactionEmoji,
  currentUserId,
  onEdit,
  onVote,
  isHighlighted,
  onOpenFilePreview,
  readReceipt,
  onCardAction,
  onOpenWorkflow,
  verifiedSender,
  onSaveAsEmoji,
  canPin = true,
}: Readonly<{
  msg: ChatMessage;
  isSelf: boolean;
  onReply: (msg: ChatMessage) => void;
  onRecall: (msg: ChatMessage) => void;
  onOpenImage: (msg: ChatMessage) => void;
  shouldShowTime: boolean;
  getReplyMessage: (id: number) => ChatMessage | undefined;
  onScrollToMessage: (id: number) => void;
  onToggleFavorite: (msg: ChatMessage) => void;
  onTogglePin: (msg: ChatMessage) => void;
  onEditRecalled: (messageId: number) => void;
  recalledDraft?: { content: string; mentions?: Array<{ userId: number; nickname: string }> };
  multiSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (msg: ChatMessage) => void;
  onForwardSingle?: (msg: ChatMessage) => void;
  onOpenForwardView?: (items: NonNullable<ChatMessageExtra['forwardedMessages']>, title: string) => void;
  onDeleteMessage?: (msg: ChatMessage) => void;
  onReaction?: (messageId: number, emoji: string) => void;
  onPickReactionEmoji?: (messageId: number, e: React.MouseEvent) => void;
  currentUserId?: number | null;
  onEdit?: (msg: ChatMessage) => void;
  onVote?: (msg: ChatMessage, optionIds: string[]) => void;
  isHighlighted?: boolean;
  onOpenFilePreview?: (msg: ChatMessage) => void;
  readReceipt?: MessageReadReceipt;
  onCardAction?: (msg: ChatMessage, action: ChatCardAction) => void;
  onOpenWorkflow?: (instanceId: number, taskId: number | null) => void;
  verifiedSender?: boolean;
  /** 图片消息：收藏为自定义表情 */
  onSaveAsEmoji?: (msg: ChatMessage) => void;
  /** 是否允许置顶消息：群聊仅群主/管理员，单聊双方均可（默认 true） */
  canPin?: boolean;
}>) {
  const fullTimeStr = formatDateTime(msg.createdAt);
  // 机器人/系统消息（senderId 为空）的展示身份取自 extra.bot
  const botMeta = msg.senderId == null ? (msg.extra?.bot ?? null) : null;
  const displayName = botMeta?.name ?? msg.senderName;
  const displayAvatar = botMeta?.avatar ?? msg.senderAvatar;
  const [isHovered, setIsHovered] = useState(false);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [deleteConfirmPos, setDeleteConfirmPos] = useState<{ x: number; y: number } | null>(null);
  const [inlineEditing, setInlineEditing] = useState(false);
  const [inlineEditContent, setInlineEditContent] = useState('');
  const inlineEditRef = useRef<HTMLTextAreaElement>(null);
  const showBottomTime = shouldShowTime || isHovered;

  const TWO_MINUTES_MS = 2 * 60 * 1000;
  const [canRecall, setCanRecall] = useState(() => {
    const elapsed = Date.now() - new Date(msg.createdAt.replace(' ', 'T')).getTime();
    return elapsed < TWO_MINUTES_MS;
  });

  useEffect(() => {
    if (!isSelf || msg.isRecalled) return;
    const elapsed = Date.now() - new Date(msg.createdAt.replace(' ', 'T')).getTime();
    const remaining = TWO_MINUTES_MS - elapsed;
    if (remaining <= 0) {
      setCanRecall(false);
      return;
    }
    const timer = setTimeout(() => setCanRecall(false), remaining);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [msg.id, msg.createdAt, isSelf, msg.isRecalled]);

  // 24 小时内可编辑（文本消息且为自己发送）
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const canEdit =
    isSelf &&
    !msg.isRecalled &&
    msg.type === 'text' &&
    Date.now() - new Date(msg.createdAt.replace(' ', 'T')).getTime() < ONE_DAY_MS;

  const handleStartInlineEdit = useCallback(() => {
    setInlineEditContent(msg.content);
    setInlineEditing(true);
    setTimeout(() => inlineEditRef.current?.focus(), 50);
  }, [msg.content]);

  const handleCancelInlineEdit = useCallback(() => {
    setInlineEditing(false);
    setInlineEditContent('');
  }, []);

  const handleConfirmInlineEdit = useCallback(() => {
    if (!inlineEditContent.trim()) return;
    onEdit?.({ ...msg, content: inlineEditContent.trim() });
    setInlineEditing(false);
    setInlineEditContent('');
  }, [inlineEditContent, msg, onEdit]);

  const handleCopyText = useCallback(
    () => copyTextWithToast(msg.content, { success: '文本已复制', error: '复制失败' }),
    [msg.content],
  );

  const handleCopyImage = useCallback(async () => {
    try {
      // 图片写入无法回退：非安全上下文（无 Clipboard API）或不支持 ClipboardItem 时退到复制链接
      if (!canWriteClipboardItems()) {
        if (await copyText(msg.content)) Toast.success('当前环境不支持写入图片，已复制图片链接');
        else Toast.error('复制失败');
        return;
      }
      const pngBlob = await imageToPngBlob(msg.content);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      Toast.success('图片已复制');
    } catch {
      Toast.error('复制图片失败');
    }
  }, [msg.content]);

  const handleCopyFile = useCallback(async () => {
    const mimeType = getAssetMeta(msg)?.mimeType ?? 'application/octet-stream';
    try {
      const resp = await fetch(msg.content);
      if (!resp.ok) throw new Error('fetch failed');
      const blob = await resp.blob();

      // 富内容写入无法回退：非安全上下文 / 不支持 ClipboardItem 时直接改为下载
      if (canWriteClipboardItems() && mimeType.startsWith('image/')) {
        const objectUrl = URL.createObjectURL(blob);
        const pngBlob = await imageToPngBlob(objectUrl);
        URL.revokeObjectURL(objectUrl);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        Toast.success('文件（图片）已复制到剪贴板');
        return;
      }

      if (canWriteClipboardItems()) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ [mimeType]: blob })]);
          Toast.success('文件已复制到剪贴板');
          return;
        } catch {
          /* fall through to download */
        }
      }

      downloadBlob(blob, getAssetMeta(msg)?.name ?? '文件');
      Toast.info('浏览器不支持复制此类文件，已改为下载');
    } catch {
      Toast.error('复制失败');
    }
  }, [msg]);

  if (msg.type === 'system') {
    return (
      <div // NOSONAR
        id={`msg-${msg.id}`}
        style={{
          textAlign: 'center',
          padding: '0 0 4px',
          background: isHighlighted ? 'var(--semi-color-primary-light-hover)' : undefined,
          borderRadius: isHighlighted ? 8 : undefined,
          transition: 'background 0.3s ease',
        }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            lineHeight: 1.5,
            padding: '2px 10px',
            borderRadius: 999,
            background: 'var(--semi-color-fill-0)',
            cursor: 'default',
          }}
        >
          <Text type="tertiary" style={{ fontSize: 12 }}>
            {msg.content}
          </Text>
        </span>
        <Text
          type="quaternary"
          style={{
            display: 'block',
            textAlign: 'center',
            marginTop: 1,
            fontSize: 10,
            lineHeight: 1,
            opacity: showBottomTime ? 1 : 0,
            transform: `translateY(${showBottomTime ? '0' : '-2px'})`,
            transition: 'opacity 120ms ease, transform 120ms ease',
            pointerEvents: 'none',
          }}
        >
          {fullTimeStr}
        </Text>
      </div>
    );
  }

  if (msg.isRecalled) {
    return (
      <div
        id={`msg-${msg.id}`}
        style={{
          textAlign: 'center',
          padding: '4px 0',
          background: isHighlighted ? 'var(--semi-color-primary-light-hover)' : undefined,
          borderRadius: isHighlighted ? 8 : undefined,
          transition: 'background 0.3s ease',
        }}
      >
        <Tooltip content={fullTimeStr} position="top">
          <Text type="tertiary" style={{ fontSize: 12, cursor: 'default' }}>
            {isSelf ? '你' : (msg.senderName ?? '对方')}撤回了一条消息
          </Text>
        </Tooltip>
        {isSelf && recalledDraft && (
          <Button
            size="small"
            theme="borderless"
            type="primary"
            style={{ marginLeft: 4, height: 'auto', padding: '0 2px' }}
            onClick={() => onEditRecalled(msg.id)}
          >
            重新编辑
          </Button>
        )}
      </div>
    );
  }

  let bubbleBackground: string | undefined = 'transparent';
  if (isHighlighted) bubbleBackground = 'var(--semi-color-primary-light-hover)';
  else if (isSelected) bubbleBackground = 'var(--semi-color-primary-light-default)';
  let bubblePadding = '0';
  if (multiSelectMode) bubblePadding = '2px 4px';
  else if (isHighlighted) bubblePadding = '4px 6px';

  const renderReadReceipt = () => {
    if (!isSelf || !readReceipt) return null;
    const wrapStyle: React.CSSProperties = { flexShrink: 0, alignSelf: 'flex-end', marginBottom: 2, maxWidth: 88 };
    if (readReceipt.kind === 'direct') {
      return (
        <div style={wrapStyle}>
          <Text
            style={{
              fontSize: 11,
              whiteSpace: 'nowrap',
              color: readReceipt.read ? 'var(--semi-color-success)' : 'var(--semi-color-text-3)',
            }}
          >
            {readReceipt.read ? '已读' : '未读'}
          </Text>
        </div>
      );
    }
    if (readReceipt.total === 0) return null;
    if (readReceipt.readCount === 0) {
      return (
        <div style={wrapStyle}>
          <Text style={{ fontSize: 11, whiteSpace: 'nowrap', color: 'var(--semi-color-text-3)' }}>未读</Text>
        </div>
      );
    }
    const allRead = readReceipt.readCount === readReceipt.total;
    const detail = (
      <div style={{ maxWidth: 220, fontSize: 12, lineHeight: 1.7 }}>
        <div style={{ color: 'var(--semi-color-success)', marginBottom: readReceipt.unreaders.length ? 6 : 0 }}>
          已读（{readReceipt.readers.length}）：{readReceipt.readers.map((m) => m.nickname).join('、') || '无'}
        </div>
        {readReceipt.unreaders.length > 0 && (
          <div style={{ color: 'var(--semi-color-text-2)' }}>
            未读（{readReceipt.unreaders.length}）：{readReceipt.unreaders.map((m) => m.nickname).join('、')}
          </div>
        )}
      </div>
    );
    return (
      <div style={wrapStyle}>
        <Tooltip content={detail}>
          <Text
            style={{
              fontSize: 11,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
              color: allRead ? 'var(--semi-color-success)' : 'var(--semi-color-primary)',
            }}
          >
            {allRead ? '全部已读' : `${readReceipt.readCount}人已读`}
          </Text>
        </Tooltip>
      </div>
    );
  };

  return (
    <div // NOSONAR
      id={`msg-${msg.id}`}
      style={{
        display: 'flex',
        flexDirection: isSelf ? 'row-reverse' : 'row',
        gap: 8,
        alignItems: 'flex-end',
        background: bubbleBackground,
        borderRadius: 'var(--semi-border-radius-medium)',
        padding: bubblePadding,
        transition: 'background 0.3s ease',
        cursor: multiSelectMode ? 'pointer' : 'default',
      }}
      onClick={multiSelectMode ? () => onToggleSelect?.(msg) : undefined} // NOSONAR
    >
      {multiSelectMode && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexShrink: 0,
            paddingBottom: 4,
            color: isSelected ? 'var(--semi-color-primary)' : 'var(--semi-color-text-3)',
          }}
        >
          {isSelected ? <CheckSquare size={16} /> : <Square size={16} />}
        </div>
      )}
      {/* 气泡头像不叠状态点（顶部标题与会话列表已有状态表达），仅保留频道官方徽标 */}
      <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
        <UserAvatar name={displayName ?? '?'} avatar={displayAvatar} size={32} />
        {!isSelf && verifiedSender && (
          <BadgeCheck
            size={13}
            style={{ position: 'absolute', right: -2, bottom: -2, color: '#fff', fill: 'var(--semi-color-primary)' }}
            aria-label="官方频道"
          />
        )}
      </span>
      <div // NOSONAR
        style={{ maxWidth: '65%', position: 'relative' }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenuPos({ x: e.clientX, y: e.clientY });
        }}
      >
        {!isSelf && (
          <Text type="tertiary" style={{ fontSize: 11, display: 'block', marginBottom: 2, marginLeft: 4 }}>
            {displayName}
          </Text>
        )}
        {msg.replyToId &&
          (() => {
            const replied = msg.replyToMessage ?? getReplyMessage(msg.replyToId) ?? null;
            let replyText = '原消息已不在';
            let replySender = '';
            if (replied) {
              replySender = replied.senderName ?? '';
              if (replied.isRecalled) replyText = '消息已撤回';
              else if (replied.type === 'image') replyText = '[图片]';
              else if (replied.type === 'file') replyText = `[文件] ${replied.extra?.asset?.name ?? ''}`;
              else if (replied.type === 'voice') replyText = '[语音]';
              else replyText = replied.content.length > 40 ? `${replied.content.slice(0, 40)}…` : replied.content;
            }
            return (
              <button
                type="button"
                onClick={() => {
                  if (msg.replyToId) onScrollToMessage(msg.replyToId);
                }}
                style={{
                  border: 'none',
                  background: 'var(--semi-color-fill-1)',
                  borderLeft: '3px solid var(--semi-color-primary)',
                  padding: '4px 8px',
                  borderRadius: 'var(--semi-border-radius-small)',
                  marginBottom: 4,
                  fontSize: 12,
                  color: 'var(--semi-color-text-2)',
                  cursor: replied ? 'pointer' : 'default',
                  textAlign: 'left',
                  display: 'block',
                  width: '100%',
                  maxWidth: '100%',
                }}
              >
                {replySender && (
                  <span style={{ fontWeight: 600, marginRight: 4, color: 'var(--semi-color-primary)' }}>
                    {replySender}
                  </span>
                )}
                <span>{replyText}</span>
              </button>
            );
          })()}
        <div
          style={{ display: 'flex', flexDirection: 'column', alignItems: isSelf ? 'flex-end' : 'flex-start', gap: 4 }}
        >
          <div
            style={{ display: 'flex', alignItems: 'flex-end', gap: 4, flexDirection: isSelf ? 'row-reverse' : 'row' }}
          >
            <div style={{ display: 'flex', cursor: 'default' }}>
              {inlineEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220, maxWidth: 360 }}>
                  {/* 编辑框——与气泡同款圆角，仅用发光底边表示激活态 */}
                  <div
                    style={{
                      position: 'relative',
                      background: isSelf ? 'var(--semi-color-primary)' : 'var(--semi-color-fill-1)',
                      borderRadius: isSelf ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                      padding: '1px',
                      boxShadow: '0 0 0 2px var(--semi-color-primary)',
                    }}
                  >
                    <textarea
                      ref={inlineEditRef}
                      value={inlineEditContent}
                      onChange={(e) => setInlineEditContent(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleConfirmInlineEdit();
                        } else if (e.key === 'Escape') handleCancelInlineEdit();
                      }}
                      rows={Math.min(6, Math.max(2, inlineEditContent.split('\n').length))}
                      style={{
                        display: 'block',
                        width: '100%',
                        resize: 'none',
                        borderRadius: isSelf ? '11px 11px 3px 11px' : '11px 11px 11px 3px',
                        padding: '8px 12px',
                        border: 'none',
                        background: isSelf ? 'var(--semi-color-primary)' : 'var(--semi-color-fill-1)',
                        color: isSelf ? '#fff' : 'var(--semi-color-text-0)',
                        caretColor: isSelf ? '#fff' : 'var(--semi-color-primary)',
                        fontSize: 14,
                        fontFamily: 'inherit',
                        outline: 'none',
                        lineHeight: 1.5,
                        wordBreak: 'break-word',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  {/* 操作行：快捷键提示 + 图标按钮 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: isSelf ? 'flex-end' : 'flex-start',
                      gap: 6,
                    }}
                  >
                    <Text type="quaternary" style={{ fontSize: 11, lineHeight: 1, userSelect: 'none' }}>
                      Enter 保存 · Esc 取消
                    </Text>
                    <Button
                      size="small"
                      theme="solid"
                      type="primary"
                      icon={<Check size={11} />}
                      aria-label="保存编辑"
                      onClick={handleConfirmInlineEdit}
                      style={{ padding: '2px 8px', height: 22, borderRadius: 'var(--semi-border-radius-large)' }}
                    />
                    <Button
                      size="small"
                      theme="borderless"
                      type="tertiary"
                      icon={<XIcon size={11} />}
                      aria-label="取消编辑"
                      onClick={handleCancelInlineEdit}
                      style={{ padding: '2px 6px', height: 22, borderRadius: 'var(--semi-border-radius-large)' }}
                    />
                  </div>
                </div>
              ) : (
                <MessageContent
                  msg={msg}
                  isSelf={isSelf}
                  onOpenImage={onOpenImage}
                  onOpenForwardView={onOpenForwardView}
                  currentUserId={currentUserId}
                  onVote={onVote}
                  onOpenFilePreview={onOpenFilePreview}
                  onCardAction={onCardAction}
                  onOpenWorkflow={onOpenWorkflow}
                />
              )}
            </div>
            <div style={{ display: 'flex', gap: 2, flexShrink: 0, paddingBottom: 2 }}>
              {isSelf && canRecall && !msg.isRecalled && (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <Tooltip content="撤回（2分钟内有效）" position="top">
                    <div style={{ display: 'flex' }}>
                      <Button
                        size="small"
                        theme="borderless"
                        type="tertiary"
                        icon={<RotateCcw size={12} />}
                        onClick={() => onRecall(msg)}
                        style={{ padding: '2px 4px', height: 'auto', minWidth: 'auto' }}
                      />
                    </div>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Reaction bar */}
        {(msg.reactions?.length ?? 0) > 0 && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 4,
              marginTop: 4,
              justifyContent: isSelf ? 'flex-end' : 'flex-start',
            }}
          >
            {(msg.reactions ?? []).map((r) => {
              const reacted = currentUserId !== null && r.userIds.includes(currentUserId ?? 0);
              return (
                <button
                  key={r.emoji}
                  type="button"
                  title={`${r.count} 人`}
                  onClick={() => onReaction?.(msg.id, r.emoji)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    background: reacted ? 'var(--semi-color-primary-light-default)' : 'var(--semi-color-fill-1)',
                    border: reacted ? '1px solid var(--semi-color-primary)' : '1px solid var(--semi-color-border)',
                    borderRadius: 'var(--semi-border-radius-large)',
                    padding: '1px 7px',
                    fontSize: 13,
                    cursor: 'pointer',
                    lineHeight: 1.5,
                  }}
                >
                  <span>{r.emoji}</span>
                  <span
                    style={{ fontSize: 11, color: reacted ? 'var(--semi-color-primary)' : 'var(--semi-color-text-2)' }}
                  >
                    {r.count}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              title="添加表情回应"
              onClick={(e) => onPickReactionEmoji?.(msg.id, e)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 26,
                height: 26,
                background: 'var(--semi-color-fill-0)',
                border: '1px dashed var(--semi-color-border)',
                borderRadius: 'var(--semi-border-radius-large)',
                cursor: 'pointer',
                fontSize: 14,
                color: 'var(--semi-color-text-3)',
              }}
            >
              +
            </button>
          </div>
        )}
        <Text
          type="tertiary"
          style={{
            position: 'absolute',
            bottom: -14,
            [isSelf ? 'right' : 'left']: 4,
            fontSize: 10,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            cursor: 'default',
            opacity: showBottomTime ? 1 : 0,
            transform: `translateY(${showBottomTime ? '0' : '-2px'})`,
            transition: 'opacity 120ms ease, transform 120ms ease',
            pointerEvents: 'none',
            padding: '0 2px',
          }}
        >
          {fullTimeStr}
          {msg.isEdited && (
            <span style={{ marginLeft: 4, color: 'var(--semi-color-text-3)', fontStyle: 'italic' }}>已编辑</span>
          )}
        </Text>
        {contextMenuPos && (
          <CursorContextDropdown
            point={contextMenuPos}
            contextKey={msg.id}
            onClose={() => setContextMenuPos(null)}
            render={
              <Dropdown.Menu>
                {!msg.isRecalled && (
                  <div
                    style={{
                      display: 'flex',
                      gap: 4,
                      padding: '4px 8px',
                      borderBottom: '1px solid var(--semi-color-border)',
                    }}
                  >
                    {['👍', '❤️', '😂', '😮', '😢', '👎'].map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          onReaction?.(msg.id, emoji);
                          setContextMenuPos(null);
                        }}
                        style={{
                          fontSize: 18,
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          padding: '0 2px',
                          lineHeight: 1,
                        }}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
                <Dropdown.Item
                  icon={<CornerDownLeft size={12} />}
                  onClick={() => {
                    onReply(msg);
                    setContextMenuPos(null);
                  }}
                >
                  回复
                </Dropdown.Item>
                {isSelf && canRecall && !msg.isRecalled && (
                  <Dropdown.Item
                    icon={<RotateCcw size={12} />}
                    onClick={() => {
                      onRecall(msg);
                      setContextMenuPos(null);
                    }}
                  >
                    撤回
                  </Dropdown.Item>
                )}
                {canEdit && (
                  <Dropdown.Item
                    icon={<Pencil size={12} />}
                    onClick={() => {
                      handleStartInlineEdit();
                      setContextMenuPos(null);
                    }}
                  >
                    编辑
                  </Dropdown.Item>
                )}
                {msg.type === 'text' && (
                  <Dropdown.Item
                    icon={<Copy size={12} />}
                    onClick={() => {
                      void handleCopyText();
                      setContextMenuPos(null);
                    }}
                  >
                    复制
                  </Dropdown.Item>
                )}
                {msg.type === 'image' && (
                  <Dropdown.Item
                    icon={<Copy size={12} />}
                    onClick={() => {
                      void handleCopyImage();
                      setContextMenuPos(null);
                    }}
                  >
                    复制
                  </Dropdown.Item>
                )}
                {msg.type === 'image' && !msg.isRecalled && onSaveAsEmoji && (
                  <Dropdown.Item
                    icon={<SmilePlus size={12} />}
                    onClick={() => {
                      onSaveAsEmoji(msg);
                      setContextMenuPos(null);
                    }}
                  >
                    收藏为表情
                  </Dropdown.Item>
                )}
                {msg.type === 'file' && (
                  <Dropdown.Item
                    icon={<Copy size={12} />}
                    onClick={() => {
                      void handleCopyFile();
                      setContextMenuPos(null);
                    }}
                  >
                    复制
                  </Dropdown.Item>
                )}
                {msg.type === 'file' && (
                  <Dropdown.Item
                    icon={<Download size={12} />}
                    onClick={() => {
                      const a = document.createElement('a');
                      a.href = msg.content;
                      a.download = getAssetMeta(msg)?.name ?? '文件';
                      a.click();
                      setContextMenuPos(null);
                    }}
                  >
                    下载
                  </Dropdown.Item>
                )}
                <Dropdown.Item
                  icon={<Bookmark size={12} />}
                  onClick={() => {
                    onToggleFavorite(msg);
                    setContextMenuPos(null);
                  }}
                >
                  {msg.extra?.isFavorited ? '取消收藏' : '收藏'}
                </Dropdown.Item>
                {canPin && (
                  <Dropdown.Item
                    icon={<Pin size={12} />}
                    onClick={() => {
                      onTogglePin(msg);
                      setContextMenuPos(null);
                    }}
                  >
                    {msg.extra?.isPinned ? '取消置顶消息' : '置顶消息'}
                  </Dropdown.Item>
                )}
                {!msg.isRecalled && (
                  <Dropdown.Item
                    icon={<Trash2 size={12} />}
                    type="danger"
                    onClick={() => {
                      const pos = contextMenuPos;
                      setContextMenuPos(null);
                      if (pos) setDeleteConfirmPos(pos);
                    }}
                  >
                    删除
                  </Dropdown.Item>
                )}
                {!msg.isRecalled && (
                  <Dropdown.Item
                    icon={<Forward size={12} />}
                    onClick={() => {
                      onForwardSingle?.(msg);
                      setContextMenuPos(null);
                    }}
                  >
                    转发
                  </Dropdown.Item>
                )}
                {!msg.isRecalled && (
                  <Dropdown.Item
                    icon={<CheckSquare size={12} />}
                    onClick={() => {
                      onToggleSelect?.(msg);
                      setContextMenuPos(null);
                    }}
                  >
                    多选
                  </Dropdown.Item>
                )}
              </Dropdown.Menu>
            }
          />
        )}
        {deleteConfirmPos && (
          <Popconfirm
            title="确定要删除这条消息吗？"
            content="删除后不可恢复"
            trigger="custom"
            visible={Boolean(deleteConfirmPos)}
            onConfirm={() => {
              onDeleteMessage?.(msg);
              setDeleteConfirmPos(null);
            }}
            onCancel={() => setDeleteConfirmPos(null)}
          >
            <span
              style={{
                position: 'fixed',
                left: deleteConfirmPos.x,
                top: deleteConfirmPos.y,
                pointerEvents: 'none',
                width: 1,
                height: 1,
              }}
            />
          </Popconfirm>
        )}
      </div>
      {renderReadReceipt()}
    </div>
  );
});
