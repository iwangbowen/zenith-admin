import { Button, Checkbox, Select, Space, Tag, TextArea, TreeSelect, Typography } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { WikiDocReadReceipts, WikiDocTreeNode } from '@zenith/shared/wiki';
import AppModal from '@/components/AppModal';
import { toMoveTreeData } from './wiki-tree';

const { Text } = Typography;

export interface DocPagerItem {
  id: number;
  title: string;
}

/** 上一篇 / 下一篇导航（按目录树展示序） */
export function DocPager({
  prevDoc,
  nextDoc,
  onSelect,
}: {
  prevDoc: DocPagerItem | null;
  nextDoc: DocPagerItem | null;
  onSelect: (id: number) => void;
}) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      {prevDoc ? (
        <Button
          theme="borderless"
          icon={<ChevronLeft size={14} />}
          style={{ maxWidth: '48%' }}
          onClick={() => onSelect(prevDoc.id)}
        >
          <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 240, color: 'inherit' }}>
            上一篇：{prevDoc.title}
          </Text>
        </Button>
      ) : (
        <span />
      )}
      {nextDoc ? (
        <Button
          theme="borderless"
          icon={<ChevronRight size={14} />}
          iconPosition="right"
          style={{ maxWidth: '48%' }}
          onClick={() => onSelect(nextDoc.id)}
        >
          <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 240, color: 'inherit' }}>
            下一篇：{nextDoc.title}
          </Text>
        </Button>
      ) : (
        <span />
      )}
    </div>
  );
}

/** 移动文档弹窗：选择目标父级（page 侧负责执行 mutation 与展开目标层级） */
export function MoveDocModal({
  target,
  parentId,
  treeData,
  loading,
  onParentChange,
  onCancel,
  onOk,
}: {
  target: { id: number; title: string } | null;
  parentId: number | null;
  treeData: WikiDocTreeNode[];
  loading: boolean;
  onParentChange: (parentId: number | null) => void;
  onCancel: () => void;
  onOk: () => void;
}) {
  return (
    <AppModal
      title={`移动「${target?.title ?? ''}」`}
      visible={!!target}
      closeOnEsc
      width={480}
      onCancel={onCancel}
      onOk={onOk}
      okButtonProps={{ loading }}
    >
      <TreeSelect
        style={{ width: '100%' }}
        placeholder="选择目标父文档，留空则移动到根级"
        treeData={toMoveTreeData(treeData, target?.id ?? -1)}
        value={parentId ?? undefined}
        onChange={(v) => onParentChange(v === undefined ? null : Number(v))}
        showClear
        filterTreeNode
      />
    </AppModal>
  );
}

/** 阅读确认名单弹窗：错误态单独展示，不以 0 统计冒充「均已确认」 */
export function ReadReceiptsModal({
  visible,
  onClose,
  spinning,
  isError,
  onRetry,
  data,
}: {
  visible: boolean;
  onClose: () => void;
  spinning: boolean;
  isError: boolean;
  onRetry: () => void;
  data: WikiDocReadReceipts | undefined;
}) {
  return (
    <AppModal title="阅读确认情况" visible={visible} closeOnEsc width={520} footer={null} onCancel={onClose}>
      {spinning && !data ? (
        <PageLoading inline />
      ) : (
        <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
          <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 8 }}>
            应确认范围为空间成员；空间成员之外的确认单独计入已确认，不计入未确认分母。
          </Text>
          {isError ? (
            <div style={{ marginBottom: 8 }}>
              <Text type="danger">名单加载失败，以下统计不可信。</Text>
              <Button size="small" style={{ marginLeft: 8 }} onClick={onRetry}>
                重试
              </Button>
            </div>
          ) : null}
          <Text strong>已确认（{data?.confirmed.length ?? 0}）</Text>
          <div style={{ margin: '8px 0 16px' }}>
            {(data?.confirmed ?? []).map((r) => (
              <div key={r.userId} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}>
                <Text>{r.nickname}</Text>
                <Text type="tertiary" size="small">
                  {r.confirmedAt}
                </Text>
              </div>
            ))}
            {data?.confirmed.length === 0 ? <Text type="tertiary">还没有人确认</Text> : null}
          </div>
          {(data?.outsideConfirmed?.length ?? 0) > 0 ? (
            <div style={{ margin: '0 0 16px' }}>
              <Text strong>成员外确认（{data?.outsideConfirmed?.length ?? 0}）</Text>
              <div style={{ marginTop: 8 }}>
                {(data?.outsideConfirmed ?? []).map((r) => (
                  <div key={r.userId} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}>
                    <Text>{r.nickname}</Text>
                    <Text type="tertiary" size="small">
                      {r.confirmedAt}
                    </Text>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <Text strong>未确认（{data?.unconfirmed.length ?? 0}）</Text>
          <div style={{ marginTop: 8 }}>
            {(data?.unconfirmed ?? []).map((r) => (
              <Tag key={r.userId} size="small" style={{ margin: '0 6px 6px 0' }}>
                {r.nickname}
              </Tag>
            ))}
            {!isError && data?.unconfirmed.length === 0 ? <Text type="tertiary">空间成员均已确认</Text> : null}
          </div>
        </div>
      )}
    </AppModal>
  );
}

/** 评论输入区（发表/@提及/标记问题）：状态由页面按文档隔离持有，本组件纯受控 */
export function CommentComposer({
  text,
  onTextChange,
  replyTo,
  onClearReply,
  mentionIds,
  onMentionChange,
  mentionOptions,
  isQuestion,
  onQuestionChange,
  submitting,
  onSubmit,
}: {
  text: string;
  onTextChange: (v: string) => void;
  replyTo: { authorName?: string | null } | null;
  onClearReply: () => void;
  mentionIds: number[];
  onMentionChange: (ids: number[]) => void;
  mentionOptions: Array<{ value: number; label: string }>;
  isQuestion: boolean;
  onQuestionChange: (v: boolean) => void;
  submitting: boolean;
  onSubmit: () => void;
}) {
  return (
    <>
      {replyTo ? (
        <div style={{ marginBottom: 4 }}>
          <Tag closable onClose={onClearReply}>
            回复 {replyTo.authorName ?? '评论'}
          </Tag>
        </div>
      ) : null}
      <TextArea value={text} onChange={onTextChange} placeholder="写下你的评论..." rows={2} maxCount={1000} />
      <div
        style={{
          marginTop: 8,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <Space spacing={8}>
          <Select
            multiple
            size="small"
            style={{ minWidth: 160 }}
            placeholder="@ 提及同事（选填）"
            value={mentionIds}
            maxTagCount={2}
            showRestTagsPopover
            showClear
            filter
            onChange={(v) => onMentionChange((v as number[]) ?? [])}
            optionList={mentionOptions}
          />
          <Checkbox checked={isQuestion} onChange={(e) => onQuestionChange(!!e.target.checked)}>
            标记为问题
          </Checkbox>
        </Space>
        <Button theme="solid" loading={submitting} disabled={!text.trim()} onClick={onSubmit}>
          发表评论
        </Button>
      </div>
    </>
  );
}
