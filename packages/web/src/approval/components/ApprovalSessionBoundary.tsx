import { lazy, Suspense, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banner, Button, Spin } from '@douyinfe/semi-ui';
import { authContract } from '@zenith/shared/identity';
import { api, contractKey } from '@/lib/contract-query';
import { approvalRequest } from '../lib/approval-request';
import { clearApprovalSession } from '../lib/session';

const ApprovalChangePassword = lazy(() => import('./ApprovalChangePassword'));
const loading = <div className="ap-empty"><Spin /></div>;

export default function ApprovalSessionBoundary({ children }: { children: ReactNode }) {
  const me = useQuery({ queryKey: contractKey(authContract.me), queryFn: () => api(authContract.me, { client: approvalRequest, silent: true }), retry: false });
  if (me.isPending) return loading;
  if (!me.data) return <div className="ap-empty"><Banner type="danger" description="无法确认当前会话，请重试或重新登录" /><Button onClick={() => void me.refetch()}>重试</Button><Button onClick={clearApprovalSession}>重新登录</Button></div>;
  if (me.data.requirePasswordChange) return <Suspense fallback={loading}><ApprovalChangePassword /></Suspense>;
  return children;
}
