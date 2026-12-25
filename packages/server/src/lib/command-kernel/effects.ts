/**
 * 业务副作用处理器与 durable 命令终结器的统一注册入口。
 *
 * 通过动态 import 延迟加载：API 线程仅创建命令与 effects，只有真正执行 effect 的
 * Worker 或 durable 提交事务尽早注册时才需要加载对应领域服务。
 */
let loaded: Promise<void> | null = null;

export function ensureCommandEffectHandlersRegistered(): Promise<void> {
  loaded ??= (async () => {
    const [{ registerPaymentCommandEffects }, { registerPaymentOpsCommandEffects }, { registerMpCommandEffects }] =
      await Promise.all([import('./effects/payment'), import('./effects/payment-ops'), import('./effects/mp')]);
    registerPaymentCommandEffects();
    registerPaymentOpsCommandEffects();
    registerMpCommandEffects();
  })().catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}
