import { createContext, useContext, useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { MEMBER_TOKEN_KEY, MEMBER_REFRESH_TOKEN_KEY } from '@zenith/shared/core';
import type { ApiResponse, BodyOf } from '@zenith/shared/core';
import {
  memberAuthContract,
  type Member,
  type MemberLoginResult,
  type MemberLoginResponse,
} from '@zenith/shared/member';
import { authContract, type CaptchaVerifyResult } from '@zenith/shared/identity';
import { api, apiRaw } from '@/lib/contract-query';
import { getPreciseOs } from '@/utils/client-os';
import { trackerPrepareLogout } from '@/lib/tracker-boot';
import { memberRequest } from '../utils/member-request';
import { MEMBER_SESSION_INVALIDATED_EVENT } from '../utils/member-auth-return';
import { memberQueryClient } from '../lib/member-query';

export type MemberLoginParams = BodyOf<typeof memberAuthContract.login>;

export type MemberRegisterParams = BodyOf<typeof memberAuthContract.register>;

export interface MemberAuthState {
  member: Member | null;
  loading: boolean;
}

let memberAuthSnapshot: MemberAuthState = { member: null, loading: true };

/** 供路由 beforeLoad 同步读取最新会员会话快照，避免 React 状态提交前守卫读到旧值。 */
export function getMemberAuthSnapshot(): MemberAuthState {
  return memberAuthSnapshot;
}

interface MemberAuthContextValue extends MemberAuthState {
  login: (params: MemberLoginParams) => Promise<ApiResponse<MemberLoginResponse>>;
  verifyCaptcha: (params: {
    captchaId: string;
    captchaOffset: number;
    captchaDurationMs: number;
  }) => Promise<CaptchaVerifyResult>;
  register: (params: MemberRegisterParams) => Promise<ApiResponse<MemberLoginResult>>;
  logout: () => void;
  refresh: () => Promise<void>;
  updateMember: (member: Member) => void;
}

const MemberAuthContext = createContext<MemberAuthContextValue | null>(null);

export function MemberAuthProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [state, setState] = useState<MemberAuthState>(() => memberAuthSnapshot);
  const updateState = useCallback((next: MemberAuthState) => {
    memberAuthSnapshot = next;
    setState(next);
  }, []);

  const fetchMember = useCallback(async () => {
    const token = localStorage.getItem(MEMBER_TOKEN_KEY);
    if (!token) {
      updateState({ member: null, loading: false });
      return;
    }
    try {
      const res = await apiRaw(memberAuthContract.me, { client: memberRequest, silent: true });
      if (res.code === 0) {
        updateState({ member: res.data, loading: false });
      } else if (res.code === -1 || res.code === 429 || res.code >= 500) {
        // 网络错误（如后端未就绪），不清除 token，只重置 loading
        updateState({ ...memberAuthSnapshot, loading: false });
      } else {
        localStorage.removeItem(MEMBER_TOKEN_KEY);
        localStorage.removeItem(MEMBER_REFRESH_TOKEN_KEY);
        updateState({ member: null, loading: false });
      }
    } catch {
      updateState({ ...memberAuthSnapshot, loading: false });
    }
  }, [updateState]);

  useEffect(() => {
    const clearSession = () => {
      memberQueryClient.clear();
      updateState({ member: null, loading: false });
    };
    globalThis.addEventListener(MEMBER_SESSION_INVALIDATED_EVENT, clearSession);
    fetchMember();
    return () => globalThis.removeEventListener(MEMBER_SESSION_INVALIDATED_EVENT, clearSession);
  }, [fetchMember, updateState]);

  /** 登录 / 注册成功后的统一落地：持久化双 token 并切换为已登录态 */
  const applyLoginResult = useCallback(
    (result: MemberLoginResult) => {
      localStorage.setItem(MEMBER_TOKEN_KEY, result.token.accessToken);
      localStorage.setItem(MEMBER_REFRESH_TOKEN_KEY, result.token.refreshToken);
      updateState({ member: result.member, loading: false });
    },
    [updateState],
  );

  const login = useCallback(
    async (params: MemberLoginParams) => {
      // 直接消费响应包络：code / message 决定登录页的错误提示分支，不走 api() 解包
      // 精确 OS 自报（Win11 等 UA 冻结的系统）；拿不到时服务端回退 UA 解析
      const os = await getPreciseOs();
      const res = await apiRaw(
        memberAuthContract.login,
        { body: { ...params, ...(os === undefined ? {} : { os }) } },
        { client: memberRequest, silent: true, skipAuth: true },
      );
      // 失败防护命中的响应是验证码挑战（不是登录成功）：交给调用方展示验证码后重新提交
      if (res.code === 0 && !('captchaRequired' in res.data)) applyLoginResult(res.data);
      return res;
    },
    [applyLoginResult],
  );

  const verifyCaptcha = useCallback(
    (params: { captchaId: string; captchaOffset: number; captchaDurationMs: number }) =>
      api(authContract.verifyCaptcha, { body: params }, { client: memberRequest, silent: true, skipAuth: true }),
    [],
  );

  const register = useCallback(
    async (params: MemberRegisterParams) => {
      const res = await apiRaw(
        memberAuthContract.register,
        { body: params },
        { client: memberRequest, silent: true, skipAuth: true },
      );
      if (res.code === 0) applyLoginResult(res.data);
      return res;
    },
    [applyLoginResult],
  );

  const logout = useCallback(() => {
    // 请求构造会在本行同步读取当前 token，随后再清理本地身份。
    apiRaw(memberAuthContract.logout, { client: memberRequest, silent: true, skipAuth: true }).catch(() => {});
    // 退出前用当前会员 token 尽力发送旧身份事件，避免残留队列被下一个账号接管
    trackerPrepareLogout();
    localStorage.removeItem(MEMBER_TOKEN_KEY);
    localStorage.removeItem(MEMBER_REFRESH_TOKEN_KEY);
    memberQueryClient.clear();
    updateState({ member: null, loading: false });
  }, [updateState]);

  const updateMember = useCallback(
    (member: Member) => {
      updateState({ ...memberAuthSnapshot, member });
    },
    [updateState],
  );

  // 稳定引用：避免 Provider 每次渲染都生成新 value 导致所有消费组件级联重渲染
  const value = useMemo(
    () => ({ ...state, login, verifyCaptcha, register, logout, refresh: fetchMember, updateMember }),
    [state, login, verifyCaptcha, register, logout, fetchMember, updateMember],
  );

  return <MemberAuthContext.Provider value={value}>{children}</MemberAuthContext.Provider>;
}

// oxlint-disable-next-line react/only-export-components
export function useMemberAuth(): MemberAuthContextValue {
  const ctx = useContext(MemberAuthContext);
  if (!ctx) {
    throw new Error('useMemberAuth 必须在 MemberAuthProvider 内使用');
  }
  return ctx;
}
