import { isCommandTerminal } from '@zenith/shared/core';
import { commandContract } from '@zenith/shared/platform';
import { useApiQuery } from '@/lib/contract-query';

/** 查询 durable 命令状态；非终态按轮询间隔刷新，页面刷新后可直接用 commandId 恢复进度。 */
export function useCommandStatus(commandId: string | null | undefined, options?: { enabled?: boolean }) {
  return useApiQuery(
    commandContract.detail,
    { params: { id: commandId ?? '00000000-0000-0000-0000-000000000000' } },
    {
      enabled: Boolean(commandId) && (options?.enabled ?? true),
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status && isCommandTerminal(status) ? false : 1500;
      },
    },
  );
}
