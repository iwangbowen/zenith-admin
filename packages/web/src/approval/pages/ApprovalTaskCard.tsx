import { type ApprovalListItem, type ApprovalTab } from '../lib/queries';
import { INSTANCE_STATUS_MAP as STATUS_MAP } from '@/components/workflow/workflow-runtime';
import { Button, Checkbox, Tag } from '@douyinfe/semi-ui';
import WorkflowPriorityTag from '@/components/workflow/WorkflowPriorityTag';
import WorkflowHandledTaskTag from '@/components/workflow/WorkflowHandledTaskTag';
import WorkflowSummaryLine from '@/components/workflow/WorkflowSummaryLine';
import { UserAvatar } from '@/components/UserAvatar';
import { formatDateTime } from '@/utils/date';
import WorkflowSLATag from '@/components/workflow/WorkflowSLATag';
import { Check } from 'lucide-react';

interface CardProps {
  item: ApprovalListItem;
  tab: ApprovalTab;
  onOpen: () => void;
  onQuickApprove?: () => void;
  quickApproving?: boolean;
  batchMode?: boolean;
  checked?: boolean;
}

/** 现场手写、下游自选和必填附件逐条处理；个人签名可显式确认后批量使用。 */
export function isBatchable(item: ApprovalListItem): boolean {
  return item.canBatchApprove === true && item.pendingTaskId != null;
}

/** 列表快捷同意没有签名确认步骤，只适用于无需签名的节点。 */
function isQuickable(item: ApprovalListItem): boolean {
  return item.canQuickApprove === true && isBatchable(item);
}

export function TaskCard({
  item,
  tab,
  onOpen,
  onQuickApprove,
  quickApproving,
  batchMode,
  checked,
}: Readonly<CardProps>) {
  const status = STATUS_MAP[item.status];
  const handledTask = tab === 'handled' ? item.handledTask : undefined;
  const ccUnread = tab === 'cc' && item.ccTaskId != null && !item.ccReadAt;
  const quickable = tab === 'pending' && isQuickable(item);
  const batchable = tab === 'pending' && isBatchable(item);
  // 列表快捷同意：无需签名/加签选人时展示（意见必填等由服务端校验兜底，失败引导进详情）
  const canQuick = quickable && onQuickApprove != null && !batchMode;
  const dim = batchMode && !batchable;
  // SLA 未配置时不占位；footer 只有在有实质内容（代办/时限/签名/快捷操作）时才渲染，避免空分割线。
  const hasSla = item.slaLevel != null && item.slaLevel !== 'none' && item.slaOverdueSec != null;
  const hasFooterContent =
    tab === 'pending' &&
    (item.pendingDelegatedFromName != null ||
      hasSla ||
      item.pendingSignaturePolicy === 'reusable' ||
      item.pendingSignaturePolicy === 'handwritten' ||
      canQuick);

  return (
    <div
      className={`ap-card${checked ? ' ap-card--checked' : ''}${dim ? ' ap-card--dim' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${item.title}${item.pendingDelegatedFromName ? `，代${item.pendingDelegatedFromName}审批` : ''}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="ap-card__title-row">
        {batchMode && batchable && <Checkbox checked={checked} className="ap-card__check" aria-label="选择" />}
        {ccUnread && <span className="ap-dot" aria-label="未读" />}
        <span className="ap-card__title">{item.title}</span>
        {(item.priority === 'high' || item.priority === 'urgent') && <WorkflowPriorityTag priority={item.priority} />}
        {handledTask ? (
          <WorkflowHandledTaskTag task={handledTask} />
        ) : (
          status && (
            <Tag size="small" color={status.color} style={{ flexShrink: 0 }}>
              {status.text}
            </Tag>
          )
        )}
      </div>
      {handledTask && (
        <div className="ap-card__meta">
          {handledTask.nodeName} · 第 {handledTask.round} 轮
          {handledTask.decision?.targetNodeName ? ` · 退回至 ${handledTask.decision.targetNodeName}` : ''}
        </div>
      )}
      {tab === 'pending' && (
        <div className="ap-card__meta">
          {item.pendingTaskNodeName} · {item.pendingTaskKind === 'suggestion' ? '待提交建议' : '待我处理'}
        </div>
      )}
      <WorkflowSummaryLine items={item.summary} />
      <div className="ap-card__meta">
        <UserAvatar
          name={item.initiatorName ?? '—'}
          avatar={item.initiatorAvatar ?? undefined}
          size={18}
          semiSize="extra-extra-small"
        />
        <span>{item.initiatorName ?? '—'}</span>
        <span>·</span>
        <span>{item.definitionName ?? '—'}</span>
        <span>·</span>
        <span>
          {tab === 'handled' && item.myActionAt ? formatDateTime(item.myActionAt) : formatDateTime(item.createdAt)}
        </span>
      </div>
      {hasFooterContent && (
        <div className="ap-card__footer">
          {item.pendingDelegatedFromName && (
            <Tag size="small" color={item.pendingDelegationMode === 'suggest' ? 'orange' : 'violet'}>
              {item.pendingDelegationMode === 'suggest'
                ? `建议代${item.pendingDelegatedFromName}审批`
                : `代${item.pendingDelegatedFromName}审批`}
            </Tag>
          )}
          <WorkflowSLATag level={item.slaLevel} overdueSec={item.slaOverdueSec} deadline={item.slaDeadline} />
          {item.pendingSignaturePolicy === 'reusable' && (
            <Tag size="small" color="blue">
              需签名
            </Tag>
          )}
          {item.pendingSignaturePolicy === 'handwritten' && (
            <Tag size="small" color="amber">
              需现场手写
            </Tag>
          )}
          <span style={{ flex: 1 }} />
          {canQuick && (
            <Button
              size="small"
              theme="light"
              type="primary"
              icon={<Check size={13} />}
              loading={quickApproving}
              onClick={(e) => {
                e.stopPropagation();
                onQuickApprove();
              }}
            >
              同意
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
