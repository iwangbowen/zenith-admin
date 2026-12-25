import * as z from 'zod';
import { defineContract, op } from '../../core/contract';
import { loginCaptchaChallengeSchema } from '../../identity/contracts/auth';
import {
  memberChangePasswordSchema,
  memberDeactivateSchema,
  memberLoginSchema,
  memberRefreshTokenSchema,
  memberRegisterSchema,
  memberResetPasswordSchema,
  memberSmsCodeSchema,
  memberUpdateProfileSchema,
} from '../validation';
import { memberSchema } from './members';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const memberTokenSchema = z
  .object({
    accessToken: z.string().meta({ example: '******' }),
    refreshToken: z.string().meta({ example: '******' }),
  })
  .meta({ id: 'MemberToken' });

export type MemberToken = z.infer<typeof memberTokenSchema>;

export const memberLoginResultSchema = z
  .object({
    member: memberSchema,
    token: memberTokenSchema,
  })
  .meta({ id: 'MemberLoginResult' });

export type MemberLoginResult = z.infer<typeof memberLoginResultSchema>;

/** 会员登录结果：成功签发即 memberLoginResultSchema，失败防护命中时返回验证码挑战（不锁定账号） */
export const memberLoginResponseSchema = z
  .union([memberLoginResultSchema, loginCaptchaChallengeSchema])
  .meta({ id: 'MemberLoginResponse' });

export type MemberLoginResponse = z.infer<typeof memberLoginResponseSchema>;

export const memberRefreshResultSchema = z
  .object({
    accessToken: z.string(),
    refreshToken: z
      .string()
      .meta({ description: '续签同时轮换 refresh token：客户端必须以新值替换本地保存的 refresh token' }),
  })
  .meta({ id: 'MemberRefreshResult' });

export type MemberRefreshResult = z.infer<typeof memberRefreshResultSchema>;

export const memberSmsCodeResultSchema = z
  .object({
    sent: z.boolean(),
    devCode: z
      .string()
      .optional()
      .meta({ description: '仅开发模式（NODE_ENV=development）回传，便于联调；其他环境永不返回' }),
  })
  .meta({ id: 'MemberSmsCodeResult' });

export type MemberSmsCodeResult = z.infer<typeof memberSmsCodeResultSchema>;

export const memberDeactivationResultSchema = z
  .object({
    status: z.enum(['pending', 'closed']),
    blockers: z.array(z.enum(['wallet_balance', 'payment_in_flight', 'auto_renewal'])),
  })
  .meta({ id: 'MemberDeactivationResult' });

export type MemberDeactivationResult = z.infer<typeof memberDeactivationResultSchema>;

// ─── 契约（会员前台认证） ────────────────────────────────────────────────────

export const memberAuthContract = defineContract(
  '/api/member/auth',
  {
    smsCode: op.post('/sms-code', {
      command: {
        type: 'member.auth.sms-code',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberSmsCodeSchema,
      response: memberSmsCodeResultSchema,
      summary: '发送会员短信验证码',
      public: true,
    }),
    register: op.post('/register', {
      command: {
        type: 'member.auth.register',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberRegisterSchema,
      response: memberLoginResultSchema,
      summary: '会员注册',
      public: true,
    }),
    login: op.post('/login', {
      command: {
        type: 'member.auth.login',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberLoginSchema,
      response: memberLoginResponseSchema,
      summary: '会员登录',
      public: true,
    }),
    refresh: op.post('/refresh', {
      command: {
        type: 'member.auth.refresh',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberRefreshTokenSchema,
      response: memberRefreshResultSchema,
      summary: '刷新会员令牌',
      public: true,
    }),
    resetPassword: op.post('/reset-password', {
      command: {
        type: 'member.auth.reset-password',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberResetPasswordSchema,
      summary: '会员重置密码（短信验证码）',
      public: true,
    }),
    logout: op.post('/logout', {
      command: { type: 'member.auth.logout', execution: 'sync', idempotency: 'natural' },
      summary: '会员退出登录',
    }),
    me: op.get('/me', { response: memberSchema, summary: '获取当前会员', unmasked: true }),
    updateProfile: op.put('/profile', {
      command: {
        type: 'member.auth.profile-update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      body: memberUpdateProfileSchema,
      response: memberSchema,
      summary: '修改会员资料',
      unmasked: true,
    }),
    changePassword: op.put('/password', {
      command: {
        type: 'member.auth.password-change',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      body: memberChangePasswordSchema,
      summary: '修改会员密码',
    }),
    deactivate: op.post('/deactivate', {
      command: {
        type: 'member.auth.deactivate',
        execution: 'sync',
        idempotency: 'protocol',
      },
      body: memberDeactivateSchema,
      response: memberDeactivationResultSchema,
      summary: '申请注销会员账户',
    }),
  },
  { tags: ['MemberAuth'], security: 'member-bearer' },
);
