import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import { MemberAuthProvider } from './hooks/useMemberAuth';
import { memberQueryClient } from './lib/member-query';
import { memberRouter } from './router';

export default function MemberApp() {
  return (
    <QueryClientProvider client={memberQueryClient}>
      <MaintenanceBoundary>
        <MemberAuthProvider>
          <RouterProvider router={memberRouter} />
        </MemberAuthProvider>
      </MaintenanceBoundary>
    </QueryClientProvider>
  );
}
