import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACCOUNT_SWITCH_BROADCAST_KEY,
  ACCOUNTS_STORE_KEY,
  IMPERSONATION_STORE_KEY,
  MAX_STORED_ACCOUNTS,
  PREFERENCES_KEY,
  REFRESH_TOKEN_KEY,
  TABS_STORAGE_KEY,
  TOKEN_KEY,
} from '@zenith/shared/core';
import { authContract, impersonationContract, type LoginResponse } from '@zenith/shared/identity';
import { apiRaw } from '@/lib/contract-query';
import { AuthContext, type AuthContextValue, type AuthStatus } from '@/hooks/useAuth';
import { PermissionContext } from '@/hooks/usePermission';
import {
  AuthRejectedError,
  authKeys,
  authSessionQueryOptions,
  updateCachedAuthUser,
  type AuthSession,
} from '@/hooks/queries/auth';
import {
  broadcastSwitchAndReload,
  clearParkedAccounts,
  getParkedAccount,
  listParkedAccounts,
  parkAccount,
  reloadForExternalAccountSwitch,
  removeParkedAccount,
  takeParkedAccount,
  type StoredAccount,
} from '@/lib/account-store';
import {
  clearImpersonationMarker,
  readImpersonationMarker,
  writeImpersonationMarker,
  type ImpersonationMarker,
} from '@/lib/impersonation-store';
import { ADMIN_AUTH_INVALIDATED_EVENT } from '@/utils/request';
import { getPreciseOs } from '@/utils/client-os';
import { collectDeviceInfo, getDeviceId, isLoginResponse } from '@/lib/auth-device';
import { AUTH_INVALIDATED_REASON_KEY } from '@/utils/http-client';
import { scopedStorageKey } from '@/utils/storage';
import { LOCK_SCREEN_STORAGE_KEYS } from '@/hooks/useLockScreen';
import { subscribeWsStatus, useWebSocket } from '@/hooks/useWebSocket';
import { invalidateCurrentUserAccess } from '@/hooks/queries/menus';
import { prefetchLoggedInShell } from '@/lib/shell-prefetch';
import { parseDateTimeParam } from '@/utils/date';

const AUTH_PUBLIC_QUERY_ROOT = 'auth-public';

/** 清除跟随账号的本地状态（偏好缓存、多标签页、锁屏凭证），账号切换与退出共用 */
function clearAccountScopedData(): void {
  localStorage.removeItem(PREFERENCES_KEY);
  localStorage.removeItem(TABS_STORAGE_KEY);
  for (const key of LOCK_SCREEN_STORAGE_KEYS) localStorage.removeItem(key);
}

function clearStoredUserData(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  clearImpersonationMarker();
  clearAccountScopedData();
}

export function AuthProvider({ children }: Readonly<{ children: ReactNode }>) {
  const queryClient = useQueryClient();
  const initialCredentials = Boolean(localStorage.getItem(TOKEN_KEY));
  const [hasCredentials, setHasCredentials] = useState(initialCredentials);
  const hasCredentialsRef = useRef(initialCredentials);
  const previousCredentialsRef = useRef(initialCredentials);

  const sessionQuery = useQuery({
    ...authSessionQueryOptions(),
    enabled: hasCredentials,
  });

  useWebSocket((message) => {
    if (
      message.type === 'identity:permissions-changed' &&
      (message.payload.userId === null || message.payload.userId === sessionQuery.data?.user.id)
    ) {
      invalidateCurrentUserAccess(queryClient, message.payload.userId === null);
      void import('@/hooks/queries/identity-access-governance').then(({ identityAccessGovernanceKeys }) => {
        void queryClient.invalidateQueries({ queryKey: identityAccessGovernanceKeys.workflowResults });
      });
    }
  }, hasCredentials);

  useEffect(() => {
    if (!hasCredentials) return;
    return subscribeWsStatus((connected) => {
      if (connected) invalidateCurrentUserAccess(queryClient);
    });
  }, [hasCredentials, queryClient]);

  useEffect(() => {
    if (!hasCredentials) return;
    const boundary = parseDateTimeParam(sessionQuery.data?.permissionBoundaryAt)?.getTime();
    if (!boundary) return;
    const refresh = () => invalidateCurrentUserAccess(queryClient);
    const timer = setTimeout(refresh, Math.min(Math.max(0, boundary - Date.now() + 100), 2_147_000_000));
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() >= boundary) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [hasCredentials, sessionQuery.data?.permissionBoundaryAt, sessionQuery.dataUpdatedAt, queryClient]);

  const setCredentialPresence = useCallback((present: boolean) => {
    hasCredentialsRef.current = present;
    setHasCredentials(present);
  }, []);

  const clearIdentityCache = useCallback(async () => {
    const predicate = (query: { queryKey: readonly unknown[] }) => query.queryKey[0] !== AUTH_PUBLIC_QUERY_ROOT;
    await queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
    queryClient.getMutationCache().clear();
  }, [queryClient]);

  const transitionToAnonymous = useCallback(() => {
    setCredentialPresence(false);
    clearStoredUserData();
    void queryClient.cancelQueries({ queryKey: authKeys.all });
  }, [queryClient, setCredentialPresence]);

  const fetchCurrentSession = useCallback(async (): Promise<AuthSession | undefined> => {
    if (!hasCredentialsRef.current) return undefined;
    try {
      return await queryClient.fetchQuery({ ...authSessionQueryOptions(), staleTime: 0 });
    } catch (error) {
      if (error instanceof AuthRejectedError) transitionToAnonymous();
      return undefined;
    }
  }, [queryClient, transitionToAnonymous]);

  const activateSession = useCallback(
    async (token: LoginResponse['token']) => {
      hasCredentialsRef.current = true;
      await clearIdentityCache();
      clearImpersonationMarker();
      localStorage.setItem(TOKEN_KEY, token.accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY, token.refreshToken);
      // 先完成 /me 再打开 hasCredentials：否则 App 会因会话查询未就绪进入 checking，
      // 卸载整个 Router 与登录页，随后重新挂载登录页造成「刷新一下又回到登录页」的闪动。
      try {
        const session = fetchCurrentSession();
        prefetchLoggedInShell(queryClient, session);
        await session;
      } finally {
        if (hasCredentialsRef.current) setHasCredentials(true);
      }
    },
    [clearIdentityCache, fetchCurrentSession, queryClient],
  );

  // ─── 账号切换器 ────────────────────────────────────────────────────
  const [parkedAccounts, setParkedAccounts] = useState<StoredAccount[]>(() => listParkedAccounts());
  const syncParkedAccounts = useCallback(() => setParkedAccounts(listParkedAccounts()), []);

  /** 把当前活跃账号快照为可停靠账号（凭证取槽位最新值，资料取 /me 缓存） */
  const snapshotCurrentAccount = useCallback((): StoredAccount | null => {
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    if (!refreshToken) return null;
    const cached = queryClient.getQueryData<AuthSession>(authKeys.me);
    const u = cached?.user;
    if (!u) return null;
    return {
      userId: u.id,
      username: u.username,
      nickname: u.nickname,
      avatar: u.avatar ?? undefined,
      tenantName: u.tenantName ?? null,
      refreshToken,
      lastUsedAt: Date.now(),
    };
  }, [queryClient]);

  /** 添加账号模式登录成功：停靠原账号 → 写入新账号凭证 → 整页重载 */
  const activateAddedAccount = useCallback(
    (data: LoginResponse) => {
      const current = snapshotCurrentAccount();
      if (current && current.userId !== data.user.id) parkAccount(current);
      removeParkedAccount(data.user.id);
      clearImpersonationMarker();
      localStorage.setItem(TOKEN_KEY, data.token.accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY, data.token.refreshToken);
      clearAccountScopedData();
      broadcastSwitchAndReload();
    },
    [snapshotCurrentAccount],
  );

  // ─── 模拟登录 ──────────────────────────────────────────────────────
  const [impersonationMarker, setImpersonationMarker] = useState<ImpersonationMarker | null>(() =>
    readImpersonationMarker(),
  );

  /**
   * 回到操作者身份：用停靠的操作者 refreshToken 换发会话并整页重载；
   * 凭证已失效则回登录页（登录页保留操作者快捷入口）。目标身份的 access token 一并丢弃。
   */
  const restoreOperator = useCallback(
    async (marker: ImpersonationMarker) => {
      clearImpersonationMarker();
      const operator = getParkedAccount(marker.operatorUserId);
      if (!operator) {
        transitionToAnonymous();
        return;
      }
      // 不提前清 TOKEN_KEY：其他标签页会把「token 被移除」当成退出登录而闪回登录页；成功后直接覆盖并广播重载
      const res = await apiRaw(
        authContract.refresh,
        { body: { refreshToken: operator.refreshToken } },
        { silent: true, skipAuth: true },
      );
      if (res.code === 0 && res.data?.accessToken) {
        takeParkedAccount(operator.userId);
        localStorage.setItem(TOKEN_KEY, res.data.accessToken);
        localStorage.setItem(REFRESH_TOKEN_KEY, res.data.refreshToken ?? operator.refreshToken);
        clearAccountScopedData();
        // 模拟令牌失效触发的 401 已写入「登录状态已失效」提示；成功回切后不该在下次登录页出现
        try {
          sessionStorage.removeItem(AUTH_INVALIDATED_REASON_KEY);
        } catch {
          /* ignore */
        }
        broadcastSwitchAndReload();
        return;
      }
      // 网络异常：不误删可能仍有效的操作者会话
      if (res.code !== -1) removeParkedAccount(operator.userId);
      transitionToAnonymous();
    },
    [transitionToAnonymous],
  );

  const startImpersonation = useCallback<AuthContextValue['startImpersonation']>(
    (result) => {
      const operator = snapshotCurrentAccount();
      if (!operator) {
        // 没有可回切的操作者凭证（理论上不会发生）：拒绝进入模拟态，避免结束后无处可去
        throw new Error('当前登录态缺少可回切的凭证，请重新登录后再试');
      }
      parkAccount(operator);
      clearAccountScopedData();
      writeImpersonationMarker({
        impersonationId: result.impersonation.id,
        operatorUserId: operator.userId,
        operatorUsername: operator.username,
        targetUserId: result.target.id,
        targetUsername: result.target.username,
        targetNickname: result.target.nickname,
        readOnly: result.impersonation.readOnly,
        expiresAt: result.impersonation.expiresAt,
      });
      // 模拟态只持有目标身份的 access token：无 refresh token → 不可续签、不会被停靠
      localStorage.setItem(TOKEN_KEY, result.accessToken);
      localStorage.removeItem(REFRESH_TOKEN_KEY);
      broadcastSwitchAndReload();
    },
    [snapshotCurrentAccount],
  );

  const endImpersonation = useCallback<AuthContextValue['endImpersonation']>(
    async (options) => {
      const marker = readImpersonationMarker();
      if (!marker) return;
      // skipAuth：模拟令牌已过期 / 被吊销时服务端返回 401，不能再触发刷新与跳登录页
      if (!options?.skipServer) {
        await apiRaw(impersonationContract.end, { silent: true, skipAuth: true }).catch(() => {});
      }
      await restoreOperator(marker);
    },
    [restoreOperator],
  );

  const switchAccount = useCallback<AuthContextValue['switchAccount']>(
    async (userId) => {
      const target = getParkedAccount(userId);
      if (!target) return { ok: false, message: '该账号不在已登录列表中' };
      // 用停靠的 refreshToken 换发新令牌：既拿到凭证也校验了会话有效性（服务端会轮换 refreshToken，旧值随即失效）
      const res = await apiRaw(
        authContract.refresh,
        { body: { refreshToken: target.refreshToken } },
        { silent: true, skipAuth: true },
      );
      if (res.code !== 0 || !res.data?.accessToken) {
        if (res.code === -1) return { ok: false, message: res.message || '网络异常，切换失败，请稍后重试' };
        // 会话已失效（过期 / 被管理员下线）：移除死账号并引导重新登录
        removeParkedAccount(userId);
        syncParkedAccounts();
        return {
          ok: false,
          expired: true,
          username: target.username,
          message: res.message || '该账号登录状态已失效，请重新登录',
        };
      }
      const current = snapshotCurrentAccount();
      takeParkedAccount(userId);
      if (current && current.userId !== userId) parkAccount(current);
      localStorage.setItem(TOKEN_KEY, res.data.accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY, res.data.refreshToken ?? target.refreshToken);
      clearAccountScopedData();
      broadcastSwitchAndReload();
      return { ok: true };
    },
    [snapshotCurrentAccount, syncParkedAccounts],
  );

  /** 退出当前账号后自动切到最近使用的停靠账号；全部失效则回登录页 */
  const switchToNextParked = useCallback(async () => {
    for (;;) {
      const next = listParkedAccounts()[0];
      if (!next) {
        transitionToAnonymous();
        return;
      }
      const res = await apiRaw(
        authContract.refresh,
        { body: { refreshToken: next.refreshToken } },
        { silent: true, skipAuth: true },
      );
      if (res.code === 0 && res.data?.accessToken) {
        takeParkedAccount(next.userId);
        localStorage.setItem(TOKEN_KEY, res.data.accessToken);
        localStorage.setItem(REFRESH_TOKEN_KEY, res.data.refreshToken ?? next.refreshToken);
        clearAccountScopedData();
        broadcastSwitchAndReload();
        return;
      }
      if (res.code === -1) {
        // 网络异常：不误删可能仍有效的会话，回登录页（登录页保留快捷入口）
        transitionToAnonymous();
        return;
      }
      removeParkedAccount(next.userId);
    }
  }, [transitionToAnonymous]);

  const removeAccount = useCallback<AuthContextValue['removeAccount']>(
    async (userId) => {
      const target = getParkedAccount(userId);
      if (!target) return;
      // 服务端按 refreshToken 注销对应会话；网络失败也照常移除本地条目
      await apiRaw(
        authContract.logoutByRefresh,
        { body: { refreshToken: target.refreshToken } },
        { silent: true, skipAuth: true },
      ).catch(() => {});
      removeParkedAccount(userId);
      syncParkedAccounts();
    },
    [syncParkedAccounts],
  );

  const logoutAllAccounts = useCallback<AuthContextValue['logoutAllAccounts']>(async () => {
    const parked = listParkedAccounts();
    await Promise.allSettled(
      parked.map((a) =>
        apiRaw(
          authContract.logoutByRefresh,
          { body: { refreshToken: a.refreshToken } },
          { silent: true, skipAuth: true },
        ),
      ),
    );
    clearParkedAccounts();
    syncParkedAccounts();
    apiRaw(authContract.logout, { silent: true, skipAuth: true }).catch(() => {});
    transitionToAnonymous();
  }, [syncParkedAccounts, transitionToAnonymous]);

  // 任何路径（含 OAuth / SSO 回调）登录后，若当前用户仍留在停靠区则去重；
  // 模拟态下当前会话是目标用户，不能把碰巧停靠着的同名真实账号误删
  useEffect(() => {
    const uid = sessionQuery.data?.user?.id;
    if (uid == null || impersonationMarker) return;
    if (getParkedAccount(uid)) {
      removeParkedAccount(uid);
      syncParkedAccounts();
    }
  }, [impersonationMarker, sessionQuery.data, syncParkedAccounts]);

  // 服务端说当前不是模拟会话（令牌已被替换等）而本地仍有标记：以服务端为准清掉标记
  useEffect(() => {
    const user = sessionQuery.data?.user;
    if (!user || !impersonationMarker) return;
    if (!user.impersonation || user.id !== impersonationMarker.targetUserId) {
      clearImpersonationMarker();
      setImpersonationMarker(null);
    }
  }, [impersonationMarker, sessionQuery.data]);

  useEffect(() => {
    const wasAuthenticated = previousCredentialsRef.current;
    previousCredentialsRef.current = hasCredentials;
    if (hasCredentials || !wasAuthenticated) return;

    let active = true;
    void clearIdentityCache().then(() => {
      if (active && !hasCredentialsRef.current) {
        queryClient.removeQueries({ queryKey: authKeys.all });
      }
    });
    return () => {
      active = false;
    };
  }, [clearIdentityCache, hasCredentials, queryClient]);

  useEffect(() => {
    if (sessionQuery.error instanceof AuthRejectedError) transitionToAnonymous();
  }, [sessionQuery.error, transitionToAnonymous]);

  useEffect(() => {
    // 模拟令牌到期 / 被吊销：回到操作者身份而不是登录页
    const handleInvalidated = () => {
      const marker = readImpersonationMarker();
      if (marker) {
        void restoreOperator(marker);
        return;
      }
      transitionToAnonymous();
    };
    globalThis.addEventListener(ADMIN_AUTH_INVALIDATED_EVENT, handleInvalidated);
    return () => globalThis.removeEventListener(ADMIN_AUTH_INVALIDATED_EVENT, handleInvalidated);
  }, [restoreOperator, transitionToAnonymous]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      // 其他标签页切换了账号：整页重载为新账号，避免旧界面发新账号请求
      if (event.key === scopedStorageKey(ACCOUNT_SWITCH_BROADCAST_KEY) && event.newValue) {
        reloadForExternalAccountSwitch();
        return;
      }
      if (event.key === scopedStorageKey(ACCOUNTS_STORE_KEY)) {
        syncParkedAccounts();
        return;
      }
      if (event.key === scopedStorageKey(IMPERSONATION_STORE_KEY)) {
        setImpersonationMarker(readImpersonationMarker());
        return;
      }
      if (event.key !== scopedStorageKey(TOKEN_KEY)) return;
      if (!event.newValue) {
        transitionToAnonymous();
        return;
      }
      if (!hasCredentialsRef.current) {
        hasCredentialsRef.current = true;
        void clearIdentityCache().then(() => {
          if (!localStorage.getItem(TOKEN_KEY)) {
            transitionToAnonymous();
            return;
          }
          setHasCredentials(true);
          void fetchCurrentSession();
        });
      }
    };
    globalThis.addEventListener('storage', handleStorage);
    return () => globalThis.removeEventListener('storage', handleStorage);
  }, [clearIdentityCache, fetchCurrentSession, syncParkedAccounts, transitionToAnonymous]);

  const login = useCallback<AuthContextValue['login']>(
    async (username, password, captchaId, captchaCode, tenantCode, options) => {
      // 登录类接口保留原始响应包络：限流 429 的 retryAfterSeconds 由登录页展示倒计时，不能被 api() 解包吞掉
      const res = await apiRaw(
        authContract.login,
        {
          body: {
            username,
            password,
            captchaId,
            captchaCode,
            ...(options?.captchaOffset !== undefined ? { captchaOffset: options.captchaOffset } : {}),
            ...(options?.captchaDurationMs !== undefined ? { captchaDurationMs: options.captchaDurationMs } : {}),
            ...(options?.captchaToken !== undefined ? { captchaToken: options.captchaToken } : {}),
            tenantCode,
            deviceInfo: collectDeviceInfo(),
            deviceId: getDeviceId(),
            rememberDevice: true,
            // 精确 OS 自报（Win11 等 UA 冻结的系统）；拿不到时服务端回退 UA 解析
            os: await getPreciseOs(),
          },
        },
        { silent: true },
      );
      if (res.code === 0 && isLoginResponse(res.data)) {
        if (options?.addAccount) activateAddedAccount(res.data);
        else await activateSession(res.data.token);
      }
      return res;
    },
    [activateAddedAccount, activateSession],
  );

  const verifyMfaLogin = useCallback<AuthContextValue['verifyMfaLogin']>(
    async (challengeId, code, rememberDevice, options) => {
      const res = await apiRaw(
        authContract.mfaVerify,
        { body: { challengeId, code, rememberDevice } },
        { silent: true },
      );
      if (res.code === 0) {
        if (options?.addAccount) activateAddedAccount(res.data);
        else await activateSession(res.data.token);
      }
      return res;
    },
    [activateAddedAccount, activateSession],
  );

  const resolveSessionConflict = useCallback<AuthContextValue['resolveSessionConflict']>(
    async (ticket, options) => {
      const res = await apiRaw(authContract.resolveSessionConflict, { body: { ticket } }, { silent: true });
      if (res.code === 0 && isLoginResponse(res.data)) {
        if (options?.addAccount) activateAddedAccount(res.data);
        else await activateSession(res.data.token);
      }
      return res;
    },
    [activateAddedAccount, activateSession],
  );

  const register = useCallback<AuthContextValue['register']>(
    async (data, options) => {
      const res = await apiRaw(authContract.register, { body: data }, { silent: true });
      if (res.code === 0) {
        if (options?.addAccount) activateAddedAccount(res.data);
        else await activateSession(res.data.token);
      }
      return res;
    },
    [activateAddedAccount, activateSession],
  );

  const completeLogin = useCallback<AuthContextValue['completeLogin']>(
    async (data, options) => {
      if (options?.addAccount) activateAddedAccount(data);
      else await activateSession(data.token);
    },
    [activateAddedAccount, activateSession],
  );

  const logout = useCallback(() => {
    // 模拟态下「退出」= 结束模拟并回到操作者身份
    if (readImpersonationMarker()) {
      void endImpersonation();
      return;
    }
    apiRaw(authContract.logout, { silent: true, skipAuth: true }).catch(() => {});
    // 还有停靠账号时对齐 GitHub：退出当前账号后自动回落到最近使用的账号
    if (listParkedAccounts().length > 0) {
      void switchToNextParked();
      return;
    }
    transitionToAnonymous();
  }, [endImpersonation, switchToNextParked, transitionToAnonymous]);

  const refresh = useCallback(async () => {
    await fetchCurrentSession();
  }, [fetchCurrentSession]);

  const updateUser = useCallback<AuthContextValue['updateUser']>(
    (user) => {
      updateCachedAuthUser(queryClient, user);
    },
    [queryClient],
  );

  const session = hasCredentials ? sessionQuery.data : undefined;

  // 展示以本地标记为准（含操作者凭证归属）；标记丢失但服务端仍判定为模拟会话时按 /me 补一份只读视图
  const impersonation = useMemo<ImpersonationMarker | null>(() => {
    if (impersonationMarker) return impersonationMarker;
    const user = session?.user;
    const state = user?.impersonation;
    if (!user || !state) return null;
    return {
      impersonationId: state.id,
      operatorUserId: state.impersonatorId,
      operatorUsername: state.impersonatorName,
      targetUserId: user.id,
      targetUsername: user.username,
      targetNickname: user.nickname,
      readOnly: state.readOnly,
      expiresAt: state.expiresAt,
    };
  }, [impersonationMarker, session]);
  let status: AuthStatus;
  if (!hasCredentials) status = 'anonymous';
  else if (session) status = 'authenticated';
  // 401 由上面的 effect 立即切到 anonymous，这一帧继续显示加载态，避免闪一下「连不上服务器」
  else if (sessionQuery.error instanceof AuthRejectedError) status = 'checking';
  // 失败过就停在 unavailable：无数据的查询重新 fetch 时，TanStack Query 会把 status 重置回 pending
  // 并清空 error，若据此判为 checking，点「重试」会整页闪回加载点再弹回错误页；
  // errorUpdatedAt 不参与这次重置，是「曾经失败」的稳定信号
  else if (sessionQuery.errorUpdatedAt > 0) status = 'unavailable';
  else if (sessionQuery.isFetching || sessionQuery.isPending) status = 'checking';
  else status = 'unavailable';

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      permissions: session?.permissions ?? [],
      status,
      loading: status === 'checking',
      refreshing: sessionQuery.isFetching,
      error: sessionQuery.error,
      parkedAccounts,
      canAddAccount: parkedAccounts.length + (session?.user ? 1 : 0) < MAX_STORED_ACCOUNTS,
      login,
      verifyMfaLogin,
      resolveSessionConflict,
      register,
      completeLogin,
      logout,
      refresh,
      updateUser,
      switchAccount,
      removeAccount,
      logoutAllAccounts,
      impersonation,
      startImpersonation,
      endImpersonation,
    }),
    [
      endImpersonation,
      impersonation,
      login,
      logout,
      logoutAllAccounts,
      parkedAccounts,
      refresh,
      register,
      completeLogin,
      removeAccount,
      resolveSessionConflict,
      session,
      sessionQuery.error,
      sessionQuery.isFetching,
      startImpersonation,
      status,
      switchAccount,
      updateUser,
      verifyMfaLogin,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      <PermissionContext.Provider value={value.permissions}>{children}</PermissionContext.Provider>
    </AuthContext.Provider>
  );
}
