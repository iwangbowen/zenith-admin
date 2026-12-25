import { isCommandTerminal } from '@zenith/shared/core';
import { commandContract } from '@zenith/shared/platform';
import { useApiQuery } from '@/lib/contract-query';

export interface CommandStatusOptions {
  enabled?: boolean;
  /** 非终态轮询间隔，默认 1500ms；终态后自动停止轮询。 */
  pollIntervalMs?: number;
}

/** 查询 durable 命令状态；终态后停止轮询，页面刷新后可凭持久化的 commandId 恢复读取。 */
export function useCommandStatus(commandId: string | null | undefined, options?: CommandStatusOptions) {
  return useApiQuery(
    commandContract.detail,
    { params: { id: commandId ?? '00000000-0000-0000-0000-000000000000' } },
    {
      enabled: Boolean(commandId) && (options?.enabled ?? true),
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        if (status && isCommandTerminal(status)) return false;
        return options?.pollIntervalMs ?? 1500;
      },
    },
  );
}
