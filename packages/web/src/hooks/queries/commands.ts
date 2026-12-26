import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isCommandTerminal, type AnyOperation } from '@zenith/shared/core';
import { commandContract } from '@zenith/shared/platform';
import { resolveCommandClientKey, useApiQuery, type ApiCallOptions } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import { isTransientCommandCode } from '@/lib/command-idempotency';
import {
  commandAccountKey,
  commandOperationKeyOf,
  getCommandRecordsSnapshot,
  removeCommandRecord,
  subscribeCommandRecords,
} from '@/lib/command-status';

export interface CommandStatusOptions {
  enabled?: boolean;
  /** 活跃态轮询间隔，默认 1500ms；终态自动停止轮询。 */
  pollIntervalMs?: number;
  /** 会员 / 公开页传入独立客户端查询同一命令状态。 */
  requestOptions?: ApiCallOptions;
}

function isTransientCommandError(error: unknown): boolean {
  return error instanceof ApiError && isTransientCommandCode(error.code);
}

/** 查询 durable 命令状态；活跃态轮询，终态停止；瞬时网络/503 错误继续退避重试。 */
export function useCommandStatus(commandId: string | null | undefined, options?: CommandStatusOptions) {
  return useApiQuery(
    commandContract.detail,
    { params: { id: commandId ?? '00000000-0000-0000-0000-000000000000' } },
    {
      enabled: Boolean(commandId) && (options?.enabled ?? true),
      requestOptions: options?.requestOptions,
      refetchInterval: (query) => {
        if (query.state.status === 'error') {
          return isTransientCommandError(query.state.error) ? (options?.pollIntervalMs ?? 1500) : false;
        }
        const status = query.state.data?.status;
        if (status && isCommandTerminal(status)) return false;
        return options?.pollIntervalMs ?? 1500;
      },
    },
  );
}

export interface RecoverableCommandOptions {
  enabled?: boolean;
  pollIntervalMs?: number;
  requestOptions?: ApiCallOptions;
}

/**
 * 页面级兼容入口：从全局 durable 命令账本中读取当前操作最近的待恢复命令，
 * 实际多命令恢复、终态清理与缓存刷新由根组件的 CommandRecoveryProvider 统一承担。
 */
export function useRecoverableCommand(op: AnyOperation, options?: RecoverableCommandOptions) {
  const qc = useQueryClient();
  const records = useSyncExternalStore(subscribeCommandRecords, getCommandRecordsSnapshot, getCommandRecordsSnapshot);
  const operationKey = commandOperationKeyOf(op);
  const commandType = op.command?.type;
  const clientKey = resolveCommandClientKey(options?.requestOptions?.client, options?.requestOptions);
  const accountKey = commandAccountKey(clientKey);
  const commandId = useMemo(
    () =>
      records.find(
        (record) =>
          record.clientKey === clientKey &&
          record.accountKey === accountKey &&
          (record.operationKey === operationKey || (commandType !== undefined && record.commandType === commandType)),
      )?.commandId ?? null,
    [accountKey, clientKey, commandType, operationKey, records],
  );
  const query = useCommandStatus(commandId, {
    enabled: options?.enabled,
    pollIntervalMs: options?.pollIntervalMs,
    requestOptions: options?.requestOptions,
  });
  const status = query.data ?? null;

  useEffect(() => {
    if (!commandId) return;
    if (query.isError && !isTransientCommandError(query.error)) {
      removeCommandRecord(commandId);
      return;
    }
    if (!status || !isCommandTerminal(status.status)) return;
    removeCommandRecord(commandId);
    if (status.status === 'succeeded') void qc.invalidateQueries();
  }, [commandId, query.error, query.isError, qc, status]);

  return {
    commandId,
    status,
    isRecovering: Boolean(commandId) && (!status || !isCommandTerminal(status.status)),
  };
}
