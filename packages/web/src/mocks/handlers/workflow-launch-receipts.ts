import { stableStringify } from '@zenith/shared/core';

/** 发起流程的幂等回执缓存，按租户、用户与请求键隔离。 */
export function createLaunchReceipts<T>(findInstance: (id: number) => T | undefined) {
  const receipts = new Map<string, { instanceId: number; request: string }>();
  return (tenantId: number | null, userId: number, clientKey: string | null | undefined, body: unknown) => {
    const key = clientKey?.trim();
    const receiptKey = key ? JSON.stringify([tenantId, userId, key]) : null;
    const request = receiptKey ? stableStringify(body) : '';
    return {
      replay: () => {
        const saved = receiptKey ? receipts.get(receiptKey) : undefined;
        if (!saved) return undefined;
        if (saved.request !== request)
          return { ok: false as const, status: 409 as const, message: '同一幂等键不能提交不同内容' };
        const instance = findInstance(saved.instanceId);
        return instance
          ? { ok: true as const, instance }
          : { ok: false as const, status: 410 as const, message: '该幂等键关联的流程实例已删除' };
      },
      record: (instanceId: number) => {
        if (receiptKey) receipts.set(receiptKey, { instanceId, request });
      },
    };
  };
}
