import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isCommandTerminal, type AnyOperation } from '@zenith/shared/core';
import { commandContract } from '@zenith/shared/platform';
import { useApiQuery, type ApiCallOptions } from '@/lib/contract-query';
import { commandScopeOf, forgetCommandId, recallCommandId } from '@/lib/command-status';

export interface CommandStatusOptions {
  enabled?: boolean;
  /** 非终态轮询间隔，默认 1500ms；终态后自动停止轮询。 */
  pollIntervalMs?: number;
  /** 会员 / 公开页面使用独立客户端查询同一命令作用域。 */
  requestOptions?: ApiCallOptions;
}

/** 查询 durable 命令状态；终态后停止轮询，页面刷新后可凭持久化的 commandId 恢复读取。 */
export function useCommandStatus(commandId: string | null | undefined, options?: CommandStatusOptions) {
  return useApiQuery(
    commandContract.detail,
    { params: { id: commandId ?? '00000000-0000-0000-0000-000000000000' } },
    {
      enabled: Boolean(commandId) && (options?.enabled ?? true),
      requestOptions: options?.requestOptions,
      refetchInterval: (query) => {
        if (query.state.status === 'error') return false;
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
 * 页面级 durable 命令恢复：读取 sessionStorage 中最近一次受理的 commandId 并轮询到终态。
 * 成功后主动失效所有活跃查询，让刷新前仍在执行的写命令结果回填到当前页面。
 */
export function useRecoverableCommand(op: AnyOperation, options?: RecoverableCommandOptions) {
  const qc = useQueryClient();
  const scope = commandScopeOf(op);
  const [commandId, setCommandId] = useState<string | null>(() => (scope ? recallCommandId(scope) : null));
  const query = useCommandStatus(commandId, {
    enabled: options?.enabled,
    pollIntervalMs: options?.pollIntervalMs,
    requestOptions: options?.requestOptions,
  });
  const status = query.data ?? null;

  useEffect(() => {
    if (!commandId) return;
    if (query.isError) {
      if (scope) forgetCommandId(scope);
      setCommandId(null);
      return;
    }
    if (!status || !isCommandTerminal(status.status)) return;
    if (scope) forgetCommandId(scope);
    setCommandId(null);
    if (status.status === 'succeeded') void qc.invalidateQueries();
  }, [commandId, query.isError, status, scope, qc]);

  return {
    commandId,
    status,
    isRecovering: Boolean(commandId) && (!status || !isCommandTerminal(status.status)),
  };
}
