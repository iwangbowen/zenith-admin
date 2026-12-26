import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWebTelemetryConfig } from '../telemetry-config';
import { createWebMetricsRecorder } from './metrics';
import type { NativeFetch } from './otlp';

afterEach(() => vi.useRealTimers());

function config(interval = 10_000) {
  return resolveWebTelemetryConfig({
    VITE_OTEL_ENABLED: 'true',
    VITE_OTEL_METRIC_EXPORT_INTERVAL: String(interval),
  });
}

describe('web metrics recorder', () => {
  it('aggregates gauges, counters and histograms into OTLP JSON batches', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<NativeFetch>(async () => new Response(null, { status: 200 }));
    const recorder = createWebMetricsRecorder({
      config: config(),
      resourceAttributes: { 'service.name': 'zenith-web', 'zenith.entry': 'admin' },
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl: fetchMock,
    });
    recorder.recordGauge('web.vitals.lcp', 1200, {}, { unit: 'ms', description: 'LCP' });
    recorder.addCounter('frontend.error.count', 1, { 'error.type': 'js_error' }, { unit: '1' });
    recorder.addCounter('frontend.error.count', 2, { 'error.type': 'js_error' }, { unit: '1' });
    recorder.recordDuration(
      'http.client.request.duration',
      0.3,
      { 'http.request.method': 'GET', 'http.response.status_code': 200 },
      { bounds: [0.1, 0.5], unit: 's' },
    );
    recorder.recordDuration(
      'http.client.request.duration',
      0.75,
      { 'http.request.method': 'GET', 'http.response.status_code': 200 },
      { bounds: [0.1, 0.5], unit: 's' },
    );
    await expect(recorder.flush()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/otel/v1/metrics');
    const payload = JSON.parse(String(init.body)) as {
      resourceMetrics: Array<{
        resource: { attributes: Array<{ key: string }> };
        scopeMetrics: Array<{ metrics: Array<Record<string, unknown>> }>;
      }>;
    };
    expect(payload.resourceMetrics[0]?.resource.attributes.map((a) => a.key)).toContain('zenith.entry');
    const metrics = payload.resourceMetrics[0]?.scopeMetrics[0]?.metrics ?? [];
    const gauge = metrics.find((metric) => metric.name === 'web.vitals.lcp') as {
      gauge: { dataPoints: Array<{ asDouble: number }> };
    };
    expect(gauge.gauge.dataPoints[0]?.asDouble).toBe(1200);
    const sum = metrics.find((metric) => metric.name === 'frontend.error.count') as {
      sum: { dataPoints: Array<{ asInt: string }>; aggregationTemporality: number };
    };
    expect(sum.sum.dataPoints[0]?.asInt).toBe('3');
    expect(sum.sum.aggregationTemporality).toBe(2);
    const histogram = metrics.find((metric) => metric.name === 'http.client.request.duration') as {
      histogram: { dataPoints: Array<{ count: string; sum: number; bucketCounts: string[] }> };
    };
    expect(histogram.histogram.dataPoints[0]).toMatchObject({
      count: '2',
      sum: 1.05,
      bucketCounts: ['0', '1', '1'],
    });

    // 没有新数据时不重复上报；gauge 发送后清空，计数器保持累计值直到有新更新。
    await expect(recorder.flush()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    recorder.addCounter('frontend.error.count', 1, { 'error.type': 'js_error' }, { unit: '1' });
    await expect(recorder.flush()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    recorder.stop();
  });

  it('flushes periodically and stops its timer cleanly', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<NativeFetch>(async () => new Response(null, { status: 200 }));
    const recorder = createWebMetricsRecorder({
      config: config(2000),
      resourceAttributes: {},
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl: fetchMock,
    });
    recorder.recordGauge('web.vitals.ttfb', 80, {}, { unit: 'ms' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledOnce();
    recorder.recordGauge('web.vitals.ttfb', 90, {}, { unit: 'ms' });
    recorder.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
