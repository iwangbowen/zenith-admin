import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbExecutor } from '../db/types';

const effects = new WeakMap<DbExecutor, Map<string, () => Promise<unknown>>>();
const commandTransactionRoot = new AsyncLocalStorage<DbExecutor>();

/** 在命令事务内运行：嵌套事务登记的后置提示统一延迟到外层命令事务提交后再触发。 */
export function runWithCommandTransaction<T>(root: DbExecutor, fn: () => Promise<T>): Promise<T> {
  return commandTransactionRoot.run(root, fn);
}

/** 嵌套事务的 after-commit hint 应归并到命令外层事务，避免内层 savepoint 释放时提前触发。 */
export function resolveTransactionEffectTarget(tx: DbExecutor): DbExecutor {
  return commandTransactionRoot.getStore() ?? tx;
}

/** Hints are disposable; durable work must already be stored by the caller's transaction. */
export function rememberTransactionEffect(tx: DbExecutor, key: string, effect: () => Promise<unknown>): void {
  const target = resolveTransactionEffectTarget(tx);
  const pending = effects.get(target) ?? new Map();
  pending.set(key, effect);
  effects.set(target, pending);
}

/**
 * 若当前处于 Command Kernel 事务中，把非持久化副作用（WS 推送、后台启动）延后到提交后执行；
 * 成功接管返回 true，调用方在 false 时沿用原有调度路径。
 */
export function deferTransactionEffectIfActive(key: string, effect: () => Promise<unknown>): boolean {
  const root = commandTransactionRoot.getStore();
  if (!root) return false;
  rememberTransactionEffect(root, key, effect);
  return true;
}

/**
 * Only call after the owning transaction commits. A rolled back executor is never flushed.
 * 命令事务内的嵌套 savepoint 释放时只把提示转交给外层，不执行真实副作用。
 */
export async function flushTransactionEffects(tx: DbExecutor): Promise<void> {
  const root = commandTransactionRoot.getStore();
  if (root && root !== tx) {
    const pending = effects.get(tx);
    if (pending) {
      const rootPending = effects.get(root) ?? new Map();
      for (const [key, effect] of pending) rootPending.set(key, effect);
      effects.set(root, rootPending);
      effects.delete(tx);
    }
    return;
  }
  const pending = effects.get(tx);
  effects.delete(tx);
  await Promise.allSettled([...(pending?.values() ?? [])].map((effect) => Promise.resolve().then(effect)));
}
