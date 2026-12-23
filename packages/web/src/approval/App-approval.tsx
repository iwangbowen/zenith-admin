import { useEffect, useRef, useSyncExternalStore } from 'react';
import { RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { PageErrorBoundary } from '@/components/PageErrorBoundary';
import { approvalQueryClient } from './lib/query-client';
import { approvalSessionScope, subscribeApprovalSession } from './lib/session';
import { approvalRouter } from './router';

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
      <PageErrorBoundary>
        <ApprovalRouterHost />
      </PageErrorBoundary>
    </QueryClientProvider>
  );
}
