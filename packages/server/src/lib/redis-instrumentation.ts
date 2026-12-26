import type Redis from 'ioredis';
import { context, isSpanContextValid, SpanStatusCode, trace } from '@opentelemetry/api';
import { config } from '../config';

/**
 * ioredis 6 has no compatible official OpenTelemetry instrumentation. Wrap `sendCommand` on the
 * project's dedicated client instance and record only low-cardinality command names.
 */
export function instrumentRedisClient(client: Redis): Redis {
  const target = client as unknown as { sendCommand: (...args: unknown[]) => unknown };
  const original = target.sendCommand.bind(client);
  target.sendCommand = (...args: unknown[]) => {
    const active = trace.getActiveSpan()?.spanContext();
    if (!config.otel.enabled || !config.otel.tracesEnabled || !active || !isSpanContextValid(active)) {
      return original(...args);
    }
    const command = args[0] as { name?: unknown } | undefined;
    const operation = typeof command?.name === 'string' ? command.name.toLowerCase().slice(0, 32) : 'unknown';
    const clientDb = (client.options as { db?: unknown } | undefined)?.db;
    const namespace = typeof clientDb === 'number' ? clientDb : config.redis.db;
    const span = trace.getTracer('zenith.server').startSpan(
      `redis ${operation}`,
      {
        attributes: {
          'db.system': 'redis',
          'db.operation': operation,
          'db.namespace': String(namespace),
        },
      },
      context.active(),
    );
    try {
      const result = original(...args);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        return (result as PromiseLike<unknown>).then(
          (value) => {
            span.end();
            return value;
          },
          (error) => {
            span.recordException(error instanceof Error ? error : String(error));
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: error instanceof Error ? error.message.slice(0, 128) : 'redis_command_failed',
            });
            span.end();
            throw error;
          },
        );
      }
      span.end();
      return result;
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'redis_command_failed' });
      span.end();
      throw error;
    }
  };
  return client;
}
