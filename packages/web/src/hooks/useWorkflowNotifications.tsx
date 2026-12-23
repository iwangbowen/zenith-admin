/**
 * 工作流实时通知：WebSocket 事件消费
 *
 * - `useWorkflowRealtime`：消费 `workflow:taskCreated / taskFinished / instanceFinished`
 *   推送，失效相关 TanStack Query 缓存并对新待办弹出提醒（挂载于 AdminLayout，一处生效）
 */
import { useCallback } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Notification } from '@douyinfe/semi-ui';
import type { WsMessage } from '@zenith/shared/platform';
import { useWebSocket } from '@/hooks/useWebSocket';
import { invalidateAfterInstanceChange } from '@/hooks/queries/workflow-instances';
import { invalidateWorkflowPendingViews } from '@/hooks/queries/workflow-tasks';

/** 消费工作流 WS 事件：刷新待办列表缓存，新待办弹出提醒（点击跳转处理） */
export function useWorkflowRealtime() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const handler = useCallback(
    (msg: WsMessage) => {
      if (msg.type === 'workflow:taskCreated') {
        void import('@/hooks/queries/business-workflow-cache').then(({ invalidateBusinessWorkflow }) =>
          invalidateBusinessWorkflow(queryClient, msg.payload.instanceId),
        );
        invalidateWorkflowPendingViews(queryClient);
        const { instanceId, taskId, instanceTitle, nodeName } = msg.payload;
        const notifyId = `workflow-task-${taskId}`;
        Notification.info({
          id: notifyId,
          title: '新的审批待办',
          content: (
            <span
              style={{ cursor: 'pointer' }}
              role="link"
              tabIndex={0}
              onClick={() => {
                Notification.close(notifyId);
                void navigate({ href: `/workflow/pending?instanceId=${instanceId}&taskId=${taskId}` }).catch(() => {});
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  Notification.close(notifyId);
                  void navigate({ href: `/workflow/pending?instanceId=${instanceId}&taskId=${taskId}` }).catch(
                    () => {},
                  );
                }
              }}
            >
              「{instanceTitle}」等待你处理（节点：{nodeName}），点击查看
            </span>
          ),
          duration: 5,
          position: 'topRight',
        });
      } else if (msg.type === 'workflow:taskFinished') {
        void import('@/hooks/queries/business-workflow-cache').then(({ invalidateBusinessWorkflow }) =>
          invalidateBusinessWorkflow(queryClient, msg.payload.instanceId),
        );
        // 自己的任务被超时自动处理/或签抢占/管理员改派等场景，同步刷新待办
        invalidateWorkflowPendingViews(queryClient);
      } else if (msg.type === 'workflow:instanceFinished') {
        // 发起人视角：申请结束（通过/驳回/撤回），刷新实例运行态缓存（我的申请/抄送/已办/待办/监控/作业）。
        // helper 刻意不碰 definitions/designer/forms 等编辑态查询：被动 refetch 会覆盖设计器未保存的画布。
        invalidateAfterInstanceChange(queryClient, msg.payload.instanceId);
      }
    },
    [queryClient, navigate],
  );
  useWebSocket(handler);
}
