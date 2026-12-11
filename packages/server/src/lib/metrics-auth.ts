import { timingSafeEqual } from 'node:crypto';

/**
 * /metrics 鉴权判定（api 主端口与纯 worker 探针端口共用，口径一致）：
 * 未设置 METRICS_TOKEN 时放行（生产未设置的启动告警由 app-core 负责）；
 * 设置后要求 `Authorization: Bearer <token>`，定长比较避免逐字节泄漏时序信息。
 */
export function isMetricsRequestAuthorized(authorization: string | undefined, token: string): boolean {
  if (!token) return true;
  const provided = Buffer.from(authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
