/**
 * 业务副作用处理器与 durable 终结器的统一注册入口。
 *
 * lib 层禁止直接 import services；bootstrap 通过端口注册懒加载器，
 * API 线程提交 durable 命令或 Worker 首次执行 effect 时才加载业务处理器模块。
 */
type CommandEffectLoader = () => Promise<void> | void;

let loader: CommandEffectLoader | null = null;
let loaded: Promise<void> | null = null;

export function registerCommandEffectLoader(next: CommandEffectLoader): void {
  loader = next;
  loaded = null;
}

export function ensureCommandEffectHandlersRegistered(): Promise<void> {
  if (!loader) return Promise.resolve();
  loaded ??= Promise.resolve()
    .then(() => loader?.())
    .then(() => undefined)
    .catch((error) => {
      loaded = null;
      throw error;
    });
  return loaded;
}
