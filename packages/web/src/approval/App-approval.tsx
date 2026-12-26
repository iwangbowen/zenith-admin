import { useEffect, useRef, useSyncExternalStore } from 'react';
import { CatchBoundary, RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouteErrorFallback } from '@/router/route-fallbacks';
import { approvalQueryClient } from './lib/query-client';
import { approvalSessionScope, subscribeApprovalSession } from './lib/session';
import { approvalRouter } from './router';
import { CommandRecoveryProvider } from '@/components/CommandRecoveryProvider';
import { approvalRequest } from './lib/approval-request';

function ApprovalRouterHost() {
  const scope = useSyncExternalStore(subscribeApprovalSession, approvalSessionScope);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    void approvalRouter.invalidate();
  }, [scope]);
  return <RouterProvider router={approvalRouter} />;
}

export default function ApprovalApp() {
  return (
    <QueryClientProvider client={approvalQueryClient}>
      <CatchBoundary getResetKey={() => 'approval'} errorComponent={RouteErrorFallback}>
        <CommandRecoveryProvider clientKey="approval" client={approvalRequest}>
          <ApprovalRouterHost />
        </CommandRecoveryProvider>
      </CatchBoundary>
    </QueryClientProvider>
  );
}
