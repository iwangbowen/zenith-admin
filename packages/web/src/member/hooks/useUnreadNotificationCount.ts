import { useQuery } from '@tanstack/react-query';
import { memberSelfContract } from '@zenith/shared/member';
import { apiQueryOptions } from '@/lib/contract-query';
import { memberRequest } from '../utils/member-request';

export function useUnreadNotificationCount(enabled = true) {
  return useQuery(
    apiQueryOptions(memberSelfContract.unreadCount, {
      requestOptions: { client: memberRequest, silent: true },
      enabled,
      refetchInterval: 60_000,
    }),
  );
}
