import { CircleCheckBig, ClipboardCheck, FilePlus2, Send, type LucideIcon } from 'lucide-react';
import type { ApprovalTab } from './queries';

export const EMPTY_TEXT: Record<ApprovalTab, string> = {
  pending: '没有待办，休息一下 🎉',
  handled: '暂无已办记录',
  mine: '还没有发起过申请',
  cc: '暂无抄送',
};

/** 将管理后台工作流通知深链转换为移动审批路由；其它业务通知留在通知面板中。 */
export function mobileApprovalLink(link: string | null): { instanceId: number; taskId?: number } | null {
  if (!link) return null;
  const [path, query = ''] = link.split('?', 2);
  if (!['/workflow/applications', '/workflow/pending', '/workflow/cc'].includes(path)) return null;
  const params = new URLSearchParams(query);
  const instanceId = Number(params.get('instanceId'));
  if (!Number.isFinite(instanceId) || instanceId <= 0) return null;
  const taskId = Number(params.get('taskId'));
  return path === '/workflow/pending' && Number.isFinite(taskId) && taskId > 0
    ? { instanceId, taskId }
    : { instanceId };
}

/** 底部标签栏（主流 App TabBar）：图标 + 文字 + 角标，中间为凸起「发起」按钮 */
export const TAB_ITEMS: { key: ApprovalTab; label: string; icon: LucideIcon }[] = [
  { key: 'pending', label: '待办', icon: ClipboardCheck },
  { key: 'handled', label: '已办', icon: CircleCheckBig },
  { key: 'mine', label: '我的申请', icon: FilePlus2 },
  { key: 'cc', label: '抄送我', icon: Send },
];
