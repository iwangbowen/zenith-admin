import type { AnyOperation } from '@zenith/shared/core';
import { isCommandAccepted, type CommandAccepted } from '@zenith/shared/platform';

export type CommandStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function commandStorageKey(scope: string): string {
  return `zenith:command:${scope}`;
}

/** durable 命令在 sessionStorage 中的恢复作用域：同一命令类型按标签页保存最近一次受理 ID。 */
export function commandScopeOf(op: AnyOperation): string | null {
  return op.command?.execution === 'durable' ? op.command.type : null;
}

/** 记录最近一次 durable 提交的 commandId，页面刷新后可据此恢复执行状态。 */
export function rememberCommandId(scope: string, commandId: string, storage?: CommandStorage): void {
  try {
    (storage ?? globalThis.sessionStorage).setItem(commandStorageKey(scope), commandId);
  } catch {
    // 存储不可用（隐私模式 / SSR）时不影响提交主链路
  }
}

export function recallCommandId(scope: string, storage?: CommandStorage): string | null {
  try {
    return (storage ?? globalThis.sessionStorage).getItem(commandStorageKey(scope));
  } catch {
    return null;
  }
}

export function forgetCommandId(scope: string, storage?: CommandStorage): void {
  try {
    (storage ?? globalThis.sessionStorage).removeItem(commandStorageKey(scope));
  } catch {
    // ignore unavailable storage
  }
}

/** 判断一次 durable 操作响应是否为统一的 202 Accepted 结果。 */
export function commandAcceptedOf(value: unknown): CommandAccepted | null {
  return isCommandAccepted(value) ? value : null;
}
