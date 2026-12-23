import dayjs from 'dayjs';
import {
  OPEN_SIGNATURE_ALGORITHM,
  OPEN_SIGNATURE_TIMESTAMP_WINDOW,
  OPEN_SIGNATURE_HEADERS,
  openApiStatsContract,
  openSignatureContract,
} from '@zenith/shared/open-platform';
import type { OpenApiCallLog, OpenApiStatsGroupItem } from '@zenith/shared/open-platform';
import type { QueryOf } from '@zenith/shared/core';
import { mock } from '@/mocks/utils/contract';
import { mockOpenApiLogs } from '@/mocks/data/open-api-logs';
import { includesKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import { fail } from '@/mocks/utils/handlers';
import { mockAppSecrets, mockOAuth2Clients } from './oauth2-apps';
import { getDeveloperMockApps } from './developer-apps';

type LogFilter = QueryOf<typeof openApiStatsContract.logs>;

/** 概览 / 趋势 / 分组只按范围维度（时间 / 应用 / 环境）过滤，与服务端 rangeWhere 一致 */
function rangeFiltered(query: LogFilter): OpenApiCallLog[] {
  return mockOpenApiLogs.filter(
    (log) =>
      withinDateRange(log.createdAt, query.startTime, query.endTime) &&
      matchesFilter(log.clientId, query.clientId) &&
      matchesFilter(log.environment, query.environment),
  );
}

/** 日志表额外支持关键字、方法、结果、状态码 */
function filtered(query: LogFilter): OpenApiCallLog[] {
  const keyword = query.keyword?.toLowerCase();
  return rangeFiltered(query).filter(
    (log) =>
      includesKeyword(keyword, log.path, log.appName, { caseInsensitive: true }) &&
      matchesFilter(log.method, query.method) &&
      matchesFilter(log.success, query.success) &&
      matchesFilter(log.statusCode, query.statusCode),
  );
}

function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}

function countBy<K>(logs: OpenApiCallLog[], keyOf: (log: OpenApiCallLog) => K): Map<K, number> {
  const counts = new Map<K, number>();
  for (const log of logs) {
    const key = keyOf(log);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 真实 SHA-256（WebCrypto），保证 Demo 签名与真实网关算法一致、可互验 */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(digest);
}

/** 真实 HMAC-SHA256（WebCrypto） */
async function hmacSha256Hex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return toHex(signature);
}

/** 与服务端 canonicalizeQuery 同口径：剥离前导 ?，按 key 再按 value 排序 */
function canonicalizeQuery(query?: string): string {
  if (!query) return '';
  const qs = query.startsWith('?') ? query.slice(1) : query;
  if (!qs) return '';
  return qs
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf('=');
      return [idx >= 0 ? pair.slice(0, idx) : pair, idx >= 0 ? pair.slice(idx + 1) : ''] as const;
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

export const openPlatformHandlers = [
  // ─── 调用统计 ──────────────────────────────────────────────────────────────
  mock(openApiStatsContract.overview, ({ query, ok }) => {
    const logs = rangeFiltered(query);
    const total = logs.length;
    const success = logs.filter((l) => l.success).length;
    const today = dayjs().format('YYYY-MM-DD');
    const avg = total ? Math.round(logs.reduce((s, l) => s + l.durationMs, 0) / total) : 0;
    // 今日调用与所选区间无关（只受应用/环境范围约束），与服务端口径一致
    const todayCalls = mockOpenApiLogs.filter(
      (l) =>
        l.createdAt.startsWith(today) &&
        matchesFilter(l.clientId, query.clientId) &&
        matchesFilter(l.environment, query.environment),
    ).length;
    return ok({
      totalCalls: total,
      successCalls: success,
      failedCalls: total - success,
      successRate: total ? Math.round((success / total) * 10000) / 100 : 0,
      avgDurationMs: avg,
      p95DurationMs: percentile(
        logs.map((log) => log.durationMs),
        0.95,
      ),
      p99DurationMs: percentile(
        logs.map((log) => log.durationMs),
        0.99,
      ),
      percentilesPartial: false,
      percentileRetentionDays: 90,
      activeApps: new Set(logs.map((l) => l.clientId)).size,
      todayCalls,
      byEnvironment: Array.from(
        countBy(logs, (l) => l.environment),
        ([environment, count]) => ({ environment, count }),
      ),
      logBreakdown: {
        sampleCount: total,
        byMethod: Array.from(
          countBy(logs, (l) => l.method),
          ([method, count]) => ({ method, count }),
        ),
        byStatusCode: Array.from(
          countBy(logs, (l) => l.statusCode),
          ([statusCode, count]) => ({ statusCode, count }),
        ),
        byAuthChannel: Array.from(
          countBy(logs, (l) => l.authChannel),
          ([authChannel, count]) => ({ authChannel, count }),
        ),
      },
    });
  }),

  mock(openApiStatsContract.trend, ({ query, ok }) => {
    const logs = rangeFiltered(query);
    const map = new Map<string, { total: number; success: number; durationSum: number; maxDurationMs: number }>();
    for (const l of logs) {
      const key = query.granularity === 'hour' ? `${l.createdAt.slice(0, 13)}:00:00` : l.createdAt.slice(0, 10);
      const e = map.get(key) ?? { total: 0, success: 0, durationSum: 0, maxDurationMs: 0 };
      e.total += 1;
      if (l.success) e.success += 1;
      e.durationSum += l.durationMs;
      e.maxDurationMs = Math.max(e.maxDurationMs, l.durationMs);
      map.set(key, e);
    }
    const data = [...map.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([time, v]) => ({
        time,
        total: v.total,
        success: v.success,
        failed: v.total - v.success,
        avgDurationMs: Math.round(v.durationSum / v.total),
        maxDurationMs: v.maxDurationMs,
      }));
    return ok(data);
  }),

  mock(openApiStatsContract.byApp, ({ query, ok }) =>
    ok(
      groupBy(
        rangeFiltered(query),
        (l) => l.clientId,
        (l) => l.appName ?? l.clientId,
        query.limit,
      ),
    ),
  ),

  mock(openApiStatsContract.byEndpoint, ({ query, ok }) =>
    ok(
      groupBy(
        rangeFiltered(query),
        (l) => l.path,
        (l) => l.path,
        query.limit,
      ),
    ),
  ),

  mock(openApiStatsContract.logs, ({ query, ok, paginate }) => ok(paginate(filtered(query)))),

  // ─── 签名验签工具 ──────────────────────────────────────────────────────────
  mock(openSignatureContract.algorithm, ({ ok }) =>
    ok({
      algorithm: OPEN_SIGNATURE_ALGORITHM,
      timestampWindow: OPEN_SIGNATURE_TIMESTAMP_WINDOW,
      headers: {
        appKey: OPEN_SIGNATURE_HEADERS.appKey,
        timestamp: OPEN_SIGNATURE_HEADERS.timestamp,
        nonce: OPEN_SIGNATURE_HEADERS.nonce,
        signature: OPEN_SIGNATURE_HEADERS.signature,
      },
      stringToSignFormat: 'METHOD\\nPATH\\nCANONICAL_QUERY\\nTIMESTAMP\\nNONCE\\nSHA256_HEX(BODY)',
      steps: [
        '1. 规整 query：按参数名排序后以 k=v&k=v 拼接（无 query 则为空字符串）',
        '2. 计算请求体的 SHA-256 十六进制摘要（无 body 则对空字符串求摘要）',
        '3. 以换行符顺序拼接 METHOD、PATH、CANONICAL_QUERY、TIMESTAMP、NONCE、BODY_HASH 得到待签名串',
        '4. 用 AppSecret 作为密钥对待签名串做 HMAC-SHA256，输出十六进制即 X-Signature',
        '5. 请求时携带 X-App-Key、X-Timestamp（秒级）、X-Nonce（随机串）、X-Signature 四个请求头',
      ],
    }),
  ),

  mock(openSignatureContract.verify, async ({ body, ok }) => {
    const app = [...mockOAuth2Clients, ...getDeveloperMockApps()].find((item) => item.clientId === body.appKey);
    const secret = mockAppSecrets.get(body.appKey) ?? (app && !app.isPublic ? `oas_mock_${app.clientId}` : undefined);
    if (!app || app.isPublic || !secret) {
      return fail(400, 'AppKey 无效，或该应用未配置签名密钥（公开客户端无密钥）');
    }
    const stringToSign = [
      body.method.toUpperCase(),
      body.path,
      canonicalizeQuery(body.query),
      body.timestamp,
      body.nonce,
      await sha256Hex(body.body ?? ''),
    ].join('\n');
    const signature = await hmacSha256Hex(secret, stringToSign);
    const matched = body.signature
      ? body.signature.length === signature.length && [...body.signature].every((ch, i) => ch === signature[i])
      : undefined;
    return ok({ signature, stringToSign, matched });
  }),
];

function groupBy(
  logs: OpenApiCallLog[],
  keyFn: (l: OpenApiCallLog) => string,
  labelFn: (l: OpenApiCallLog) => string,
  limit?: number,
): OpenApiStatsGroupItem[] {
  const map = new Map<string, { label: string; total: number; success: number; dur: number }>();
  for (const l of logs) {
    const key = keyFn(l);
    const e = map.get(key) ?? { label: labelFn(l), total: 0, success: 0, dur: 0 };
    e.total += 1;
    e.dur += l.durationMs;
    if (l.success) e.success += 1;
    map.set(key, e);
  }
  return [...map.entries()]
    .map(([key, v]) => ({
      key,
      label: v.label,
      total: v.total,
      success: v.success,
      failed: v.total - v.success,
      avgDurationMs: Math.round(v.dur / v.total),
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}
