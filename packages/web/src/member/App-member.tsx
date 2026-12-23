import { useEffect, useRef } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import { PageErrorBoundary } from '@/components/PageErrorBoundary';
import { MemberAuthProvider, useMemberAuth } from './hooks/useMemberAuth';
import { memberQueryClient } from './lib/member-query';
import { memberRouter } from './router';

function MemberRouterHost() {
  const { member, loading } = useMemberAuth();
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    void memberRouter.invalidate();
  }, [member?.id, loading]);
  return <RouterProvider router={memberRouter} />;
}

export default function MemberApp() {
  return (
    <QueryClientProvider client={memberQueryClient}>
      <PageErrorBoundary>
        <MaintenanceBoundary>
          <MemberAuthProvider>
            <MemberRouterHost />
          </MemberAuthProvider>
        </MaintenanceBoundary>
      </PageErrorBoundary>
    </QueryClientProvider>
  );
}
