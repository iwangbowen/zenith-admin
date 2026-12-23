import { Button, Space, Tag, Typography } from '@douyinfe/semi-ui';
import type { WikiComment } from '@zenith/shared/wiki';

const { Text } = Typography;

/** Wiki 评论项（递归回复）（原 WikiDocCenterPage.tsx 内嵌）。 */
export function CommentItem({
  comment,
  canDelete,
  canResolve,
  canReply = true,
  onReply,
  onDelete,
  onResolve,
}: {
  comment: WikiComment;
  canDelete: (c: WikiComment) => boolean;
  canResolve: (c: WikiComment) => boolean;
  /** 评论功能关闭时隐藏回复入口（点了也无输入区可落） */
  canReply?: boolean;
  onReply: (c: WikiComment) => void;
  onDelete: (c: WikiComment) => void;
  onResolve: (c: WikiComment) => void;
}) {
  return (
    <div style={{ padding: '8px 0' }}>
      <Space spacing={8}>
        <Text strong>{comment.authorName ?? '已注销用户'}</Text>
        <Text type="tertiary" size="small">
          {comment.createdAt}
        </Text>
        {comment.isQuestion ? (
          comment.resolvedAt ? (
            <Tag size="small" color="green">
              已解决
            </Tag>
          ) : (
            <Tag size="small" color="orange">
              问题
            </Tag>
          )
        ) : null}
      </Space>
      <div style={{ margin: '4px 0' }}>{comment.content}</div>
      <Space spacing={4}>
        {canReply ? (
          <Button size="small" theme="borderless" type="tertiary" onClick={() => onReply(comment)}>
            回复
          </Button>
        ) : null}
        {comment.isQuestion && !comment.resolvedAt && canResolve(comment) ? (
          <Button size="small" theme="borderless" onClick={() => onResolve(comment)}>
            标记解决
          </Button>
        ) : null}
        {canDelete(comment) ? (
          <Button size="small" theme="borderless" type="danger" onClick={() => onDelete(comment)}>
            删除
          </Button>
        ) : null}
      </Space>
      {comment.replies?.length ? (
        <div style={{ marginLeft: 24, borderLeft: '2px solid var(--semi-color-border)', paddingLeft: 12 }}>
          {comment.replies.map((r) => (
            <CommentItem
              key={r.id}
              comment={r}
              canDelete={canDelete}
              canResolve={canResolve}
              canReply={canReply}
              onReply={onReply}
              onDelete={onDelete}
              onResolve={onResolve}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
