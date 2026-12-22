import { RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { approvalQueryClient } from './lib/query-client';
import { approvalRouter } from './router';

export default function ApprovalApp() {
  return (
    <QueryClientProvider client={approvalQueryClient}>
      <RouterProvider router={approvalRouter} />
    </QueryClientProvider>
  );
}
