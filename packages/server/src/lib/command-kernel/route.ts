import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  InvalidCommandKeyError,
  isMultipart,
  normalizeIdempotencyKey,
  type AnyOperation,
  type CommandRequestInput,
} from '@zenith/shared/core';
import { okBody } from '../openapi-schemas';
import { CommandKernelError, commandKeyInvalidError, commandKeyRequiredError } from './errors';

type RouteHandler = (c: Context) => Response | Promise<Response>;

interface ParsedEnvelope {
  code?: unknown;
  message?: unknown;
  data?: unknown;
}

function validPart(target: 'param' | 'query' | 'json', c: Context): unknown {
  try {
    return (c.req as unknown as { valid: (name: string) => unknown }).valid(target);
  } catch {
    return undefined;
  }
}

function extractCommandInput(op: AnyOperation, c: Context): CommandRequestInput {
  const params = op.params ? validPart('param', c) : undefined;
  const query = op.query ? validPart('query', c) : undefined;
  let body: unknown;
  if (op.body) {
    if (isMultipart(op.body)) {
      throw new Error(`multipart 写操作不能声明为同步 Command：${op.method.toUpperCase()} ${op.fullPath}`);
    }
    body = validPart('json', c);
  }
  return {
    ...(params !== undefined ? { params } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(body !== undefined ? { body } : {}),
  };
}

function responseWithHeaders(response: Response, extra: Record<string, string>): Response {
  try {
    for (const [key, value] of Object.entries(extra)) response.headers.set(key, value);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(extra)) headers.set(key, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

function commandErrorResponse(c: Context, error: CommandKernelError): Response {
  if (error.retryAfterSeconds !== undefined) c.header('Retry-After', String(error.retryAfterSeconds));
  return c.json(error.toBody() as never, error.status as never);
}

/**
 * 为声明了同步 Command 的契约路由施加内核包装：
 * - 标准 `Idempotency-Key`、canonical request hash、幂等回放与 409 / 425 冲突；
 * - Handler 在命令事务与所属 RLS scope 中执行，数据库写入与命令账本原子提交；
 * - 响应脱敏由外层 withDataMasking 执行，命令账本只保存原始业务结果。
 */
export function wrapSyncCommandRoute(op: AnyOperation, handler: RouteHandler): RouteHandler {
  const command = op.command;
  if (!command) return handler;
  if (command.execution !== 'sync') return handler;
  if (command.idempotency === 'natural' || command.idempotency === 'protocol') return handler;
  if (op.kind !== 'json') {
    throw new Error(`Command 只支持 JSON 响应：${op.method.toUpperCase()} ${op.fullPath}`);
  }
  if (command.idempotency === 'required' && op.method === 'get') {
    throw new Error(`GET 操作不能声明为 required Command：${op.fullPath}`);
  }
  const wrapped: RouteHandler = async (c) => {
    let captured: Response | null = null;
    try {
      const input = extractCommandInput(op, c);
      const rawKey = c.req.header('idempotency-key')?.trim() ?? '';
      let idempotencyKey: string;
      if (command.idempotency === 'derived') {
        if (!command.deriveKey) throw new Error(`derived Command 缺少 deriveKey：${command.type}`);
        idempotencyKey = command.deriveKey(input, c);
      } else {
        try {
          const normalized = normalizeIdempotencyKey(rawKey);
          if (!normalized) throw commandKeyRequiredError();
          idempotencyKey = normalized;
        } catch (error) {
          if (error instanceof InvalidCommandKeyError) throw commandKeyInvalidError();
          throw error;
        }
      }
      const [{ executeSyncCommand }, { resolveCommandContext }, { withDbExecutor }] = await Promise.all([
        import('./execute'),
        import('./context'),
        import('../../db'),
      ]);
      const outcome = await executeSyncCommand({
        context: resolveCommandContext(c),
        commandType: command.type,
        idempotencyKey,
        idempotencyMode: command.idempotency === 'required' ? 'required' : 'derived',
        input,
        retentionSeconds: command.retentionSeconds,
        maxExecutionMs: command.maxExecutionMs,
        canonicalize: command.canonicalize,
        run: async ({ tx }) => {
          const response = await withDbExecutor(tx, () => Promise.resolve(handler(c)));
          const contentType = response.headers.get('content-type') ?? '';
          if (!contentType.includes('application/json')) {
            throw new HTTPException(500, { message: '同步命令处理器必须返回 JSON 响应' });
          }
          let body: ParsedEnvelope;
          try {
            body = (await response.clone().json()) as ParsedEnvelope;
          } catch {
            throw new HTTPException(500, { message: '同步命令处理器返回了无法解析的 JSON' });
          }
          if (response.status < 200 || response.status >= 300 || body.code !== 0) {
            throw new HTTPException((response.status >= 400 ? response.status : Number(body.code) || 500) as never, {
              message: typeof body.message === 'string' ? body.message : '命令执行失败',
            });
          }
          captured = response;
          return {
            data: body.data,
            message: typeof body.message === 'string' ? body.message : 'success',
            status: response.status,
          };
        },
      });
      if (!outcome.replayed && captured) {
        return responseWithHeaders(captured, {
          'Command-Id': outcome.commandId,
          'Idempotency-Replayed': 'false',
        });
      }
      const replay = c.json(okBody(outcome.data, outcome.message), outcome.status as never);
      return responseWithHeaders(replay, {
        'Command-Id': outcome.commandId,
        'Idempotency-Replayed': 'true',
      });
    } catch (error) {
      if (error instanceof CommandKernelError) return commandErrorResponse(c, error);
      throw error;
    }
  };
  return wrapped;
}
