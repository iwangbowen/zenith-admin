import { Typography, List as SemiList } from '@douyinfe/semi-ui';
import AppModal from '@/components/AppModal';
import { getFileTypeIcon } from '@/utils/file-utils';
import type { ChatMessageExtra } from '@zenith/shared/chat';
import { safeLinkUrl } from '@/utils/safe-url';

const { Text } = Typography;

export function ForwardedMessagesModal({
  visible,
  items,
  title,
  onCancel,
}: Readonly<{
  visible: boolean;
  items: NonNullable<ChatMessageExtra['forwardedMessages']>;
  title: string;
  onCancel: () => void;
}>) {
  return (
    <AppModal title={title} visible={visible} onCancel={onCancel} footer={null} width={560}>
      <SemiList
        dataSource={items}
        split={false}
        style={{ maxHeight: 520, overflowY: 'auto' }}
        emptyContent={
          <Text type="tertiary" style={{ textAlign: 'center', display: 'block', padding: '20px 0' }}>
            暂无消息
          </Text>
        }
        renderItem={(item, idx) => (
          <SemiList.Item
            key={idx}
            style={{
              padding: '8px 10px',
              marginBottom: 12,
              background: 'var(--semi-color-fill-0)',
              borderRadius: 'var(--semi-border-radius-medium)',
              border: '1px solid var(--semi-color-border)',
            }}
            main={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <Text strong style={{ fontSize: 12 }}>
                    {item.senderName ?? '未知'}
                  </Text>
                  {item.createdAt && (
                    <Text type="tertiary" style={{ fontSize: 11 }}>
                      {item.createdAt}
                    </Text>
                  )}
                </div>
                {item.type === 'image' ? (
                  <a
                    href={safeLinkUrl(item.content)}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-block' }}
                  >
                    <img
                      src={safeLinkUrl(item.asset?.thumbnailUrl ?? item.content)}
                      alt={item.asset?.name ?? '图片'}
                      style={{
                        maxWidth: '100%',
                        maxHeight: 260,
                        borderRadius: 'var(--semi-border-radius-medium)',
                        display: 'block',
                        cursor: 'zoom-in',
                      }}
                    />
                  </a>
                ) : item.type === 'file' ? (
                  <a
                    href={safeLinkUrl(item.content)}
                    download={item.asset?.name ?? '文件'}
                    style={{
                      color: 'var(--semi-color-primary)',
                      fontSize: 13,
                      textDecoration: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    {getFileTypeIcon(item.asset?.mimeType, 16, item.asset?.name)}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 380 }}>
                      {item.asset?.name ?? '文件'}
                    </span>
                  </a>
                ) : (
                  <Text style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{item.content}</Text>
                )}
              </div>
            }
          />
        )}
      />
    </AppModal>
  );
}
