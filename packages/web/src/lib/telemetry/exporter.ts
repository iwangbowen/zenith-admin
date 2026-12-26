import type { Attributes } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-web';
import { buildTracesPayload, sendOtlpJson, type NativeFetch } from './otlp';

const EXPORT_RESULT_SUCCESS = { code: 0 } as never;
const EXPORT_RESULT_FAILED = { code: 1 } as never;

export function createOtlpSpanExporter(options: {
  url: string;
  resourceAttributes: Attributes;
  scope: { name: string; version: string };
  fetchImpl: NativeFetch;
}): SpanExporter {
  return {
    export(spans: ReadableSpan[], resultCallback) {
      try {
        const payload = buildTracesPayload(options.resourceAttributes, options.scope, spans);
        if (!payload) {
          resultCallback(EXPORT_RESULT_SUCCESS);
          return;
        }
        void sendOtlpJson(options.fetchImpl, options.url, payload).then((ok) => {
          resultCallback(ok ? EXPORT_RESULT_SUCCESS : EXPORT_RESULT_FAILED);
        });
      } catch {
        resultCallback(EXPORT_RESULT_FAILED);
      }
    },
    shutdown() {
      return Promise.resolve();
    },
    forceFlush() {
      return Promise.resolve();
    },
  };
}
