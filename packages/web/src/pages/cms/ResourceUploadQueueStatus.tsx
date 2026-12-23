import { useCmsUploadQueue } from './useCmsUploadQueue';
import { Button, Spin, Tag, Tooltip } from '@douyinfe/semi-ui';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Progress } from '@douyinfe/semi-ui';

/**
 * 上传队列状态：放在页签栏右侧（固定高度的行），不进入表格上方的文档流。
 *
 * 排在内容里会随上传状态挂载/卸载，把表格推上推下，并触发 ConfigurableTable 的高度重算（视觉上就是“闪”）；
 * 因此这里：图标占固定 14px 槽位（Spin small 同为 14px）、计数用等宽数字、
 * 进度条在上传期间常驻不卸载，布局在整批上传过程中保持不变。
 */
export function UploadQueueStatus({ queue }: Readonly<{ queue: ReturnType<typeof useCmsUploadQueue> }>) {
  const total = queue.items.length;
  if (total === 0) return null;
  const done = queue.items.filter((item) => item.state === 'success').length;
  const failed = queue.items.filter((item) => item.state === 'failed');
  const settled = done + failed.length;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        paddingRight: 8,
        color: 'var(--semi-color-text-2)',
        fontSize: 12,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 14,
          height: 14,
          flexShrink: 0,
        }}
      >
        {queue.busy ? (
          <Spin size="small" />
        ) : failed.length > 0 ? (
          <XCircle size={14} color="var(--semi-color-danger)" />
        ) : (
          <CheckCircle2 size={14} color="var(--semi-color-success)" />
        )}
      </span>
      <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
        素材上传 {done}/{total}
      </span>
      <Progress percent={Math.round((settled / total) * 100)} showInfo={false} width={80} strokeWidth={4} />
      {failed.length > 0 && (
        <Tooltip
          content={
            <div style={{ maxWidth: 320 }}>
              {failed.map((item) => (
                <div key={item.id}>
                  {item.file.name}：{item.error}
                </div>
              ))}
            </div>
          }
        >
          <Tag size="small" color="red" style={{ cursor: 'default' }}>
            {failed.length} 个失败
          </Tag>
        </Tooltip>
      )}
      {failed.length > 0 && (
        <Button theme="borderless" size="small" disabled={queue.busy} onClick={queue.retry}>
          重试
        </Button>
      )}
      <Button theme="borderless" size="small" disabled={queue.busy} onClick={queue.clear}>
        清除
      </Button>
    </div>
  );
}
