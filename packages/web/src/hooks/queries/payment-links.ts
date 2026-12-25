import type { BodyOf, InputOf, OperationHeadersInput, QueryOf } from '@zenith/shared/core';
import { paymentLinkContract, paymentLinkPublicContract, type PaymentCashierSession } from '@zenith/shared/payment';
import { contractKey, createResourceQueries, useApiMutation, useApiQuery } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';

export type PaymentLinkListParams = NonNullable<QueryOf<typeof paymentLinkContract.list>>;

/** 支付链接表单载荷：新增必填 applicationId，编辑时不可改，同一表单共用 */
export type PaymentLinkSaveValues = Partial<BodyOf<typeof paymentLinkContract.create>>;

/** 公开收银台视图按 token 缓存，链接内容变更后一并失效 */
const publicPrefix = contractKey(paymentLinkPublicContract.detail);
const publicSessionPrefix = contractKey(paymentLinkPublicContract.session);

const resource = createResourceQueries(paymentLinkContract, {
  onSaved: (qc) => {
    void qc.invalidateQueries({ queryKey: publicPrefix });
    void qc.invalidateQueries({ queryKey: publicSessionPrefix });
  },
  onDeleted: (qc) => {
    void qc.invalidateQueries({ queryKey: publicPrefix });
    void qc.invalidateQueries({ queryKey: publicSessionPrefix });
  },
});

export const paymentLinkKeys = {
  ...resource.keys,
  public: (token: string | undefined) =>
    contractKey(paymentLinkPublicContract.detail, { params: { token: token ?? '' } }),
  publicSession: (token: string | undefined, sessionToken: string | undefined) =>
    contractKey(paymentLinkPublicContract.session, {
      params: { token: token ?? '', sessionToken: sessionToken ?? '' },
    }),
};

export const usePaymentLinkList = resource.useList;
export const usePaymentLinkDetail = resource.useDetail;
export const useSavePaymentLink = resource.useSave;
/** 契约无批量删除操作，多选删除按单条并发执行 */
export const useDeletePaymentLinks = resource.useDelete;

/** 换 token 后旧公开链接立即失效：列表、详情与公开视图全部回源 */
export function useRotatePaymentLinkToken() {
  return useApiMutation(paymentLinkContract.rotateToken, {
    invalidate: (qc, _link, { params }) => {
      void qc.invalidateQueries({ queryKey: paymentLinkKeys.lists });
      void qc.invalidateQueries({ queryKey: paymentLinkKeys.detail(params.id) });
      void qc.invalidateQueries({ queryKey: publicPrefix });
      void qc.invalidateQueries({ queryKey: publicSessionPrefix });
    },
  });
}

/** 公开端点：匿名访问，请求失败不弹全局提示（页面自行渲染不可用原因） */
const publicRequestOptions = { skipAuth: true, silent: true } as const;

const SESSION_POLL_FAST_MS = 3_000;
const SESSION_POLL_NORMAL_MS = 5_000;
const SESSION_POLL_SLOW_MS = 10_000;

export function publicCashierSessionPollInterval(
  session: PaymentCashierSession | undefined,
  now = Date.now(),
): number | false {
  if (session && ['succeeded', 'failed', 'expired'].includes(session.status)) return false;
  if (!session?.createdAt) return SESSION_POLL_FAST_MS;
  const ageMs = Math.max(0, now - new Date(session.createdAt).getTime());
  if (ageMs < 30_000) return SESSION_POLL_FAST_MS;
  if (ageMs < 120_000) return SESSION_POLL_NORMAL_MS;
  return SESSION_POLL_SLOW_MS;
}

export function isPermanentPublicCashierSessionError(error: Error | null): boolean {
  return error instanceof ApiError && (error.code === 404 || error.code === 410);
}

export function shouldRetryPublicCashierSession(failureCount: number, error: Error): boolean {
  return !isPermanentPublicCashierSessionError(error) && failureCount < 3;
}

export function publicCashierSessionRetryDelay(attempt: number, error: Error): number {
  if (error instanceof ApiError && error.code === 429 && error.retryAfterSeconds) {
    return Math.min(error.retryAfterSeconds * 1_000, 60_000);
  }
  return Math.min(1_000 * 2 ** attempt, 10_000);
}

export function usePublicPaymentLink(token: string | undefined) {
  return useApiQuery(
    paymentLinkPublicContract.detail,
    { params: { token: token ?? '' } },
    {
      enabled: !!token,
      requestOptions: publicRequestOptions,
    },
  );
}

/** 下单后把收银台会话写入缓存，后续轮询直接复用同一 key */
export function usePayPublicPaymentLink() {
  return useApiMutation<
    typeof paymentLinkPublicContract.pay,
    InputOf<typeof paymentLinkPublicContract.pay> & { headers?: OperationHeadersInput }
  >(paymentLinkPublicContract.pay, {
    requestOptions: publicRequestOptions,
    invalidate: (qc, session, { params }) => {
      qc.setQueryData(paymentLinkKeys.publicSession(params.token, session.sessionToken), session);
    },
  });
}

/** 收银台会话恢复与轮询：刷新、第三方回跳均使用同一不可枚举 token */
export function usePublicPaymentCashierSession(token: string, sessionToken: string | undefined) {
  return useApiQuery(
    paymentLinkPublicContract.session,
    { params: { token, sessionToken: sessionToken ?? '' } },
    {
      enabled: !!token && !!sessionToken,
      requestOptions: publicRequestOptions,
      refetchInterval: (query) => publicCashierSessionPollInterval(query.state.data),
      retry: shouldRetryPublicCashierSession,
      retryDelay: publicCashierSessionRetryDelay,
    },
  );
}
