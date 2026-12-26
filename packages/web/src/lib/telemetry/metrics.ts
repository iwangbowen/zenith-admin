import type { Attributes } from '@opentelemetry/api';
import { millisToUnixNano, otlpAttributes, sendOtlpJson, type NativeFetch } from './otlp';
import type { WebTelemetryConfig } from '../telemetry-config';

export interface WebMetricsRecorder {
  addCounter(
    name: string,
    value: number,
    attributes?: Attributes,
    options?: { unit?: string; description?: string },
  ): void;
  recordGauge(
    name: string,
    value: number,
    attributes?: Attributes,
    options?: { unit?: string; description?: string },
  ): void;
  recordDuration(
    name: string,
    seconds: number,
    attributes: Attributes,
    options: { bounds: readonly number[]; unit?: string; description?: string },
  ): void;
  flush(keepalive?: boolean): Promise<boolean>;
  stop(): void;
}

interface MetricBase {
  name: string;
  description?: string;
  unit?: string;
}

interface GaugeState extends MetricBase {
  values: Map<string, { attributes: Attributes; value: number; timeMs: number }>;
}

interface SumState extends MetricBase {
  startTimeMs: number;
  points: Map<string, { attributes: Attributes; value: number }>;
}

interface HistogramState extends MetricBase {
  startTimeMs: number;
  bounds: readonly number[];
  points: Map<string, { attributes: Attributes; count: number; sum: number; buckets: number[] }>;
}

function attributesKey(attributes: Attributes | undefined): string {
  if (!attributes) return '';
  return Object.entries(attributes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('|');
}

function baseMetric(state: MetricBase) {
  return {
    name: state.name,
    ...(state.description ? { description: state.description } : {}),
    ...(state.unit ? { unit: state.unit } : {}),
  };
}

function sumAsNumber(value: number): { asInt?: string; asDouble?: number } {
  return Number.isInteger(value) ? { asInt: String(value) } : { asDouble: value };
}

/**
 * 轻量浏览器指标聚合器，直接产出 OTLP/JSON 指标载荷，避免引入与 @opentelemetry/api 1.9
 * 版本不匹配的 metrics SDK。计数与直方图按累计口径上报；gauge 每次更新后在下一批次发送。
 */
export function createWebMetricsRecorder(options: {
  config: WebTelemetryConfig;
  resourceAttributes: Attributes;
  scope: { name: string; version: string };
  fetchImpl: NativeFetch;
}): WebMetricsRecorder {
  const gauges = new Map<string, GaugeState>();
  const sums = new Map<string, SumState>();
  const histograms = new Map<string, HistogramState>();
  let dirty = false;
  let inFlight: Promise<boolean> | null = null;

  const getGauge = (name: string, meta?: { unit?: string; description?: string }) => {
    let state = gauges.get(name);
    if (!state) {
      state = { name, unit: meta?.unit, description: meta?.description, values: new Map() };
      gauges.set(name, state);
    }
    return state;
  };

  const getSum = (name: string, meta?: { unit?: string; description?: string }) => {
    let state = sums.get(name);
    if (!state) {
      state = { name, unit: meta?.unit, description: meta?.description, startTimeMs: Date.now(), points: new Map() };
      sums.set(name, state);
    }
    return state;
  };

  const buildPayload = () => {
    const nowNano = millisToUnixNano(Date.now());
    const metrics: Array<Record<string, unknown>> = [];

    for (const state of gauges.values()) {
      if (!state.values.size) continue;
      metrics.push({
        ...baseMetric(state),
        gauge: {
          dataPoints: [...state.values.values()].map((point) => ({
            attributes: otlpAttributes(point.attributes),
            timeUnixNano: millisToUnixNano(point.timeMs || Date.now()),
            asDouble: point.value,
          })),
        },
      });
    }

    for (const state of sums.values()) {
      if (!state.points.size) continue;
      metrics.push({
        ...baseMetric(state),
        sum: {
          aggregationTemporality: 2,
          isMonotonic: true,
          dataPoints: [...state.points.values()].map((point) => ({
            attributes: otlpAttributes(point.attributes),
            startTimeUnixNano: millisToUnixNano(state.startTimeMs),
            timeUnixNano: nowNano,
            ...sumAsNumber(point.value),
          })),
        },
      });
    }

    for (const state of histograms.values()) {
      if (!state.points.size) continue;
      metrics.push({
        ...baseMetric(state),
        histogram: {
          aggregationTemporality: 2,
          dataPoints: [...state.points.values()].map((point) => ({
            attributes: otlpAttributes(point.attributes),
            startTimeUnixNano: millisToUnixNano(state.startTimeMs),
            timeUnixNano: nowNano,
            count: String(point.count),
            sum: point.sum,
            bucketCounts: point.buckets.map(String),
            explicitBounds: [...state.bounds],
          })),
        },
      });
    }

    if (!metrics.length) return null;
    return {
      resourceMetrics: [
        {
          resource: { attributes: otlpAttributes(options.resourceAttributes) },
          scopeMetrics: [{ scope: options.scope, metrics }],
        },
      ],
    };
  };

  const flush = (keepalive = false): Promise<boolean> => {
    if (inFlight) return inFlight;
    if (!dirty) return Promise.resolve(true);
    const payload = buildPayload();
    dirty = false;
    gauges.clear();
    if (!payload) return Promise.resolve(true);
    inFlight = sendOtlpJson(options.fetchImpl, options.config.metricsUrl, payload, keepalive).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const timer = globalThis.setInterval(() => {
    void flush(false);
  }, options.config.metricExportIntervalMs);

  return {
    addCounter(name, value, attributes = {}, meta) {
      if (!Number.isFinite(value)) return;
      const state = getSum(name, meta);
      const key = attributesKey(attributes);
      const point = state.points.get(key);
      if (point) point.value += value;
      else state.points.set(key, { attributes, value });
      dirty = true;
    },
    recordGauge(name, value, attributes = {}, meta) {
      if (!Number.isFinite(value)) return;
      const state = getGauge(name, meta);
      const key = attributesKey(attributes);
      state.values.set(key, { attributes, value, timeMs: Date.now() });
      dirty = true;
    },
    recordDuration(name, seconds, attributes, meta) {
      if (!Number.isFinite(seconds)) return;
      let state = histograms.get(name);
      if (!state) {
        state = {
          name,
          unit: meta.unit ?? 's',
          description: meta.description,
          startTimeMs: Date.now(),
          bounds: meta.bounds,
          points: new Map(),
        };
        histograms.set(name, state);
      }
      const key = attributesKey(attributes);
      let point = state.points.get(key);
      if (!point) {
        point = { attributes, count: 0, sum: 0, buckets: new Array(state.bounds.length + 1).fill(0) };
        state.points.set(key, point);
      }
      const value = Math.max(0, seconds);
      point.count += 1;
      point.sum += value;
      let bucket = state.bounds.findIndex((bound) => value <= bound);
      if (bucket === -1) bucket = state.bounds.length;
      point.buckets[bucket] += 1;
      dirty = true;
    },
    flush,
    stop() {
      globalThis.clearInterval(timer);
      void flush(true);
    },
  };
}
