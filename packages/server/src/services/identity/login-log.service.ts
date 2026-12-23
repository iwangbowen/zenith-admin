/** 登录日志写入：含结构化登录方式 / 企业身份源审计字段。 */
import type { LoginAuthProtocol, LoginEventType } from '@zenith/shared/identity';
import { db } from '../../db';
import { loginLogs } from '../../db/schema';
import { lookupIpLocation } from '../../lib/ip-location';
import logger from '../../lib/logger';
import { normalizeClientLabel, resolveReportedClient } from '../../lib/request-helpers';
import { clampSmallint, truncateVarchar } from '../../lib/sanitize';
import type { DeviceInfo } from './auth.service';

export type { LoginEventType };

/** 登录鉴权审计信息：随登录结果（含 MFA / 会话冲突票据）传递并落登录日志 */
export interface LoginAuditInfo {
  protocol: LoginAuthProtocol;
  providerId?: number | null;
  providerName?: string | null;
  externalSubject?: string | null;
  idpSessionIndex?: string | null;
}

export interface LoginLogParams {
  username: string;
  eventType?: LoginEventType;
  status: 'success' | 'fail';
  message: string;
  userId?: number;
  tenantId?: number | null;
  ip: string;
  ua: string;
  /** 无 UA 可解析时（如记录被挤下线的旧会话）直接给出浏览器 / 操作系统 */
  browser?: string;
  os?: string;
  deviceInfo?: DeviceInfo;
  authProtocol?: LoginAuthProtocol | null;
  identityProviderId?: number | null;
  identityProviderName?: string | null;
  externalSubject?: string | null;
  idpSessionIndex?: string | null;
}

export async function recordLoginLog(params: LoginLogParams) {
  const { username, eventType = 'login', status, message, userId, tenantId, ip, ua, deviceInfo } = params;
  const { browser, os } = resolveReportedClient(params, ua);
  try {
    // 各列按 schema 长度截断兜底：ip / ua / browser / os 等源自不可信请求头
    await db.insert(loginLogs).values({
      username: truncateVarchar(username, 64) ?? '',
      userId,
      ip: truncateVarchar(ip, 64),
      location: ip ? truncateVarchar(lookupIpLocation(ip), 128) : null,
      browser: truncateVarchar(normalizeClientLabel(browser), 64),
      os: truncateVarchar(normalizeClientLabel(os), 64),
      userAgent: truncateVarchar(ua, 512),
      eventType,
      status,
      message: truncateVarchar(message, 256),
      authProtocol: params.authProtocol ?? null,
      identityProviderId: params.identityProviderId ?? null,
      identityProviderName: truncateVarchar(params.identityProviderName, 100),
      externalSubject: truncateVarchar(params.externalSubject, 256),
      idpSessionIndex: truncateVarchar(params.idpSessionIndex, 256),
      tenantId: tenantId ?? null,
      screenWidth: clampSmallint(deviceInfo?.screenWidth),
      screenHeight: clampSmallint(deviceInfo?.screenHeight),
      devicePixelRatio: truncateVarchar(deviceInfo?.devicePixelRatio, 8),
      gpu: truncateVarchar(deviceInfo?.gpu, 256),
      cpuCores: clampSmallint(deviceInfo?.cpuCores),
      memoryGb: truncateVarchar(deviceInfo?.memoryGb, 8),
    });
  } catch (err) {
    // 与操作日志策略对齐：登录日志写入失败只告警，不阻断登录 / 登出主流程
    logger.warn('登录日志写入失败', {
      username,
      eventType,
      status,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
