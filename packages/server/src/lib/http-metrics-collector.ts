/**
 * HTTP 指标收集器：滑动窗口 QPS / 错误率与延迟分位数。
 * 固定环形缓冲写入 O(1)，避免高频请求下数组 shift 或逐请求 GC。
 */

const HTTP_LATENCY_CAPACITY = 1000;
/** 保留 1 小时的秒桶，供独立的 fast/slow SLO 窗口读取。 */
export const HTTP_RETENTION_WINDOW_SEC = 60 * 60;
export const HTTP_DEFAULT_WINDOW_SEC = 60;

export interface HttpWindowStats {
  qps: number;
  total: number;
  errors: number;
  errorRate: number;
  /** 最近一个纳入窗口的请求时间；没有请求时为 null。 */
  latestAt: number | null;
}

export class HttpMetricsCollector {
  private totalRequests = 0;
  private totalErrors = 0;
  private total4xx = 0;
  private total5xx = 0;
  /** 固定容量延迟环形缓冲：写入 O(1)，避免高频请求下数组 shift。 */
  private readonly latencySamples = new Float64Array(HTTP_LATENCY_CAPACITY);
  private latencyCount = 0;
  private latencyCursor = 0;
  /** 每秒固定环形桶：epoch 秒取模定位，过期由时间戳判定，record 保持 O(1)。 */
  private readonly secStamp = new Int32Array(HTTP_RETENTION_WINDOW_SEC).fill(-1);
  private readonly secTotals = new Float64Array(HTTP_RETENTION_WINDOW_SEC);
  private readonly secErrors = new Float64Array(HTTP_RETENTION_WINDOW_SEC);

  record(durationMs: number, status: number): void {
    this.totalRequests += 1;
    this.latencySamples[this.latencyCursor] = durationMs;
    this.latencyCursor = (this.latencyCursor + 1) % HTTP_LATENCY_CAPACITY;
    if (this.latencyCount < HTTP_LATENCY_CAPACITY) this.latencyCount += 1;
    const isErr = status >= 400;
    if (isErr) this.totalErrors += 1;
    if (status >= 400 && status < 500) this.total4xx += 1;
    if (status >= 500) this.total5xx += 1;
    const sec = Math.floor(Date.now() / 1000);
    const idx = sec % HTTP_RETENTION_WINDOW_SEC;
    if (this.secStamp[idx] !== sec) {
      this.secStamp[idx] = sec;
      this.secTotals[idx] = 0;
      this.secErrors[idx] = 0;
    }
    this.secTotals[idx] += 1;
    if (isErr) this.secErrors[idx] += 1;
  }

  /** 最近 N 秒的窗口统计；窗口边界和最近真实事件时间一并返回，便于判断 freshness。 */
  windowStats(windowSec = HTTP_DEFAULT_WINDOW_SEC): HttpWindowStats {
    const nowSec = Math.floor(Date.now() / 1000);
    const boundedWindow = Math.max(1, Math.min(windowSec, HTTP_RETENTION_WINDOW_SEC));
    const start = nowSec - boundedWindow;
    const windowStart = nowSec - HTTP_RETENTION_WINDOW_SEC + 1;
    let total = 0;
    let errors = 0;
    let latestAt: number | null = null;
    for (let k = Math.max(start + 1, windowStart); k <= nowSec; k += 1) {
      const idx = k % HTTP_RETENTION_WINDOW_SEC;
      if (this.secStamp[idx] !== k) continue;
      const count = this.secTotals[idx];
      if (count <= 0) continue;
      total += count;
      errors += this.secErrors[idx];
      latestAt = k * 1000;
    }
    return {
      qps: Math.round((total / boundedWindow) * 100) / 100,
      total,
      errors,
      errorRate: total > 0 ? Math.round((errors / total) * 10000) / 100 : 0,
      latestAt,
    };
  }

  /** 最近 1s 的瞬时 QPS */
  currentQps(): number {
    const nowSec = Math.floor(Date.now() / 1000) - 1;
    const idx = nowSec % HTTP_RETENTION_WINDOW_SEC;
    return this.secStamp[idx] === nowSec ? this.secTotals[idx] : 0;
  }

  /** 错误率（基于默认 60 秒展示窗口） */
  currentErrorRate(): number {
    return this.windowStats().errorRate;
  }

  /** 计算延迟分位数（基于最近 1000 条） */
  percentiles(): { p50: number; p95: number; p99: number; max: number } {
    if (this.latencyCount === 0) return { p50: 0, p95: 0, p99: 0, max: 0 };
    const arr = Array.from(this.latencySamples.subarray(0, this.latencyCount)).sort((a, b) => a - b);
    const pick = (q: number) => arr[Math.min(arr.length - 1, Math.floor(arr.length * q))];
    return {
      p50: Math.round(pick(0.5) * 100) / 100,
      p95: Math.round(pick(0.95) * 100) / 100,
      p99: Math.round(pick(0.99) * 100) / 100,
      max: Math.round((arr.at(-1) ?? 0) * 100) / 100,
    };
  }

  totals(): { total: number; errors: number; total4xx: number; total5xx: number } {
    return {
      total: this.totalRequests,
      errors: this.totalErrors,
      total4xx: this.total4xx,
      total5xx: this.total5xx,
    };
  }
}
