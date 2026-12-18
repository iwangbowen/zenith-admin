import { authContract } from '@zenith/shared/identity';
import { api, contractKey } from '@/lib/contract-query';
import { approvalRequest } from './approval-request';

export const approvalMeKey = contractKey(authContract.me);

export function approvalMeQueryOptions() {
  return {
    queryKey: approvalMeKey,
    queryFn: () => api(authContract.me, { client: approvalRequest, silent: true }),
    retry: false as const,
  };
}
