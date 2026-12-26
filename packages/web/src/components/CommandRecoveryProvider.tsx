import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isCommandTerminal } from '@zenith/shared/core';
import { useCommandStatus } from '@/hooks/queries/commands';
import type { ApiCallOptions, ApiClient } from '@/lib/contract-query';
import { publicRequest } from '@/utils/request';
import { isTransientCommandCode } from '@/lib/command-idempotency';
import {
  commandAccountKey,
  getCommandRecordsSnapshot,
  removeCommandRecord,
  subscribeCommandRecords,
  type CommandClientKey,
  type StoredCommandRecord,
} from '@/lib/command-status';
import { ApiError } from '@/lib/query';

function isTransientCommandError(error: unknown): boolean {
  return error instanceof ApiError && isTransientCommandCode(error.code);
}

function RecoveredCommandWatcher({ record, client }: Readonly<{ record: StoredCommandRecord; client: ApiClient }>) {
  const qc = useQueryClient();
  const requestOptions = useMemo<ApiCallOptions>(
    () => ({
      client: record.clientKey === 'public' ? publicRequest : client,
      silent: true,
      ...(record.clientKey === 'public' ? { skipAuth: true } : {}),
    }),
    [client, record.clientKey],
  );
  const query = useCommandStatus(record.commandId, { requestOptions });
  const status = query.data ?? null;

  useEffect(() => {
    if (query.isError && !isTransientCommandError(query.error)) {
      removeCommandRecord(record.commandId);
      return;
    }
    if (!status || !isCommandTerminal(status.status)) return;
    removeCommandRecord(record.commandId);
    if (status.status === 'succeeded') void qc.invalidateQueries();
  }, [query.error, query.isError, qc, record.commandId, status]);

  return null;
}

export interface CommandRecoveryProviderProps {
  readonly clientKey: Exclude<CommandClientKey, 'public'>;
  readonly client: ApiClient;
  readonly children: ReactNode;
}

/**
 * 全局 durable 命令恢复层：按 客户端 + 账号 + commandId 读取恢复账本中的全部待完成命令，
 * 逐条轮询状态；终态后清理记录并在成功时使查询缓存失效。公开支付链接命令也在后台恢复。
 */
export function CommandRecoveryProvider({ clientKey, client, children }: CommandRecoveryProviderProps) {
  const records = useSyncExternalStore(subscribeCommandRecords, getCommandRecordsSnapshot, getCommandRecordsSnapshot);
  const accountKey = commandAccountKey(clientKey);
  const active = useMemo(
    () =>
      records.filter((record) =>
        record.clientKey === 'public'
          ? record.accountKey === 'public'
          : record.clientKey === clientKey && record.accountKey === accountKey,
      ),
    [accountKey, clientKey, records],
  );

  return (
    <>
      {children}
      {active.map((record) => (
        <RecoveredCommandWatcher
          key={`${record.clientKey}:${record.accountKey}:${record.commandId}`}
          record={record}
          client={client}
        />
      ))}
    </>
  );
}
