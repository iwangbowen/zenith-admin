import { useEffect, useRef } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { CatchBoundary, RouterProvider } from '@tanstack/react-router';
import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import { RouteErrorFallback } from '@/router/route-fallbacks';
import { MemberAuthProvider, useMemberAuth } from './hooks/useMemberAuth';
import { memberQueryClient } from './lib/member-query';
import { memberRouter } from './router';
import { CommandRecoveryProvider } from '@/components/CommandRecoveryProvider';
import { memberRequest } from './utils/member-request';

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
      <CatchBoundary getResetKey={() => 'member'} errorComponent={RouteErrorFallback}>
        <MaintenanceBoundary>
          <MemberAuthProvider>
            <CommandRecoveryProvider clientKey="member" client={memberRequest}>
              <MemberRouterHost />
            </CommandRecoveryProvider>
          </MemberAuthProvider>
        </MaintenanceBoundary>
      </CatchBoundary>
    </QueryClientProvider>
  );
}
