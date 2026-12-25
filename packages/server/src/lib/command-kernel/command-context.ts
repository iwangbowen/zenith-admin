import { AsyncLocalStorage } from 'node:async_hooks';

const commandIdStore = new AsyncLocalStorage<string>();

/** 当前命令事务 / durable effect 所属的命令 ID；用于把异步任务关联到 Command Kernel。 */
export function currentCommandId(): string | null {
  return commandIdStore.getStore() ?? null;
}

export function runWithCommandId<T>(commandId: string, fn: () => T | Promise<T>): Promise<T> {
  return Promise.resolve(commandIdStore.run(commandId, fn));
}
