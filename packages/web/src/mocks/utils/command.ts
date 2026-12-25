import { HttpResponse } from 'msw';
import {
  COMMAND_DEFAULT_SYNC_TIMEOUT_MS,
  COMMAND_ERROR_REASONS,
  InvalidCommandKeyError,
  normalizeIdempotencyKey,
  serializeCanonicalCommandInput,
  type AnyOperation,
  type CommandRequestInput,
} from '@zenith/shared/core';
import type { CommandAccepted, CommandStatusView } from '@zenith/shared/platform';

interface StoredSyncCommand {
  readonly canonical: string;
  readonly commandId: string;
  readonly status: number;
  readonly body: string;
}

interface DurableCommandRecord {
  readonly id: string;
  readonly commandType: string;
  readonly canonical: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  resultStatus: number | null;
  message: string | null;
  result: unknown;
  error: string | null;
  readonly createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

const syncCommands = new Map<string, StoredSyncCommand>();
const syncInFlight = new Set<string>();
const durableKeyToId = new Map<string, string>();
const durableCommands = new Map<string, DurableCommandRecord>();

/** 清空 MSW Command Kernel 内存状态（测试隔离用）。 */
export function resetMockCommandState(): void {
  syncCommands.clear();
  syncInFlight.clear();
  durableKeyToId.clear();
  durableCommands.clear();
}

function commandError(status: number, reason: string, message: string, retryAfterSeconds?: number): Response {
  return HttpResponse.json(
    { code: status, message, data: null, reason },
    {
      status,
      headers: retryAfterSeconds !== undefined ? { 'Retry-After': String(retryAfterSeconds) } : undefined,
    },
  );
}

function withHeaders(response: Response, extra: Record<string, string>): Response {
  try {
    for (const [key, value] of Object.entries(extra)) response.headers.set(key, value);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(extra)) headers.set(key, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

function resolveMockIdempotencyKey(op: AnyOperation, input: CommandRequestInput, request: Request): string {
  const command = op.command!;
  if (command.idempotency === 'derived') {
    if (!command.deriveKey) throw new Error(`derived Command 缺少 deriveKey：${command.type}`);
    const key = command.deriveKey(input, undefined);
    const normalized = normalizeIdempotencyKey(key);
    if (!normalized) throw new Error(`derived Command 未生成有效幂等键：${command.type}`);
    return normalized;
  }
  let normalized: string | null;
  try {
    normalized = normalizeIdempotencyKey(request.headers.get('idempotency-key'));
  } catch (error) {
    if (error instanceof InvalidCommandKeyError) {
      throw new MockCommandError(
        commandError(400, COMMAND_ERROR_REASONS.keyInvalid, 'Idempotency-Key 必须为 16–128 位 URL 安全字符'),
      );
    }
    throw error;
  }
  if (!normalized) {
    throw new MockCommandError(commandError(400, COMMAND_ERROR_REASONS.keyRequired, '缺少 Idempotency-Key 请求头'));
  }
  return normalized;
}

class MockCommandError extends Error {
  constructor(readonly response: Response) {
    super('Mock command error');
  }
}

function canonicalInput(op: AnyOperation, input: CommandRequestInput): string {
  const command = op.command!;
  const normalized = command.canonicalize ? (command.canonicalize({ ...input }) as CommandRequestInput) : input;
  return serializeCanonicalCommandInput(command.type, normalized);
}

export function commandInputOf(op: AnyOperation, params: unknown, query: unknown, body: unknown): CommandRequestInput {
  return {
    ...(params !== undefined ? { params } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(body !== undefined ? { body } : {}),
  };
}

function classifyError(record: DurableCommandRecord): CommandStatusView['errorCategory'] {
  if (!record.error && record.status !== 'failed') return null;
  if (record.resultStatus === 503) return 'timeout';
  if (record.resultStatus === 409) return 'conflict';
  if (record.resultStatus === 404) return 'not_found';
  if (record.resultStatus === 401 || record.resultStatus === 403) return 'auth';
  if (record.resultStatus === 400 || record.resultStatus === 413 || record.resultStatus === 422) {
    return 'validation';
  }
  return 'internal';
}

function statusViewOf(record: DurableCommandRecord): CommandStatusView {
  return {
    id: record.id,
    commandType: record.commandType,
    executionMode: 'durable',
    status: record.status,
    resultStatus: record.resultStatus,
    message: record.message,
    resourceRef: null,
    result: record.result,
    error: record.error,
    errorCategory: classifyError(record),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
  };
}

/** 读取 MSW 内存中 durable 命令状态；未知 ID 返回 null。 */
export function getMockCommandStatus(commandId: string): CommandStatusView | null {
  const record = durableCommands.get(commandId);
  return record ? statusViewOf(record) : null;
}

function acceptedResponse(commandId: string, status: CommandAccepted['status'], replayed: boolean): Response {
  const response = HttpResponse.json(
    {
      code: 0,
      message: replayed ? '命令状态已返回' : '命令已受理',
      data: { commandId, status, resourceRef: null } satisfies CommandAccepted,
    },
    { status: 202 },
  );
  return withHeaders(response, {
    'Command-Id': commandId,
    'Idempotency-Replayed': replayed ? 'true' : 'false',
    Location: `/api/commands/${commandId}`,
  });
}

interface MockResponseEnvelope {
  code?: unknown;
  message?: unknown;
  data?: unknown;
}

function settleDurableCommand(record: DurableCommandRecord, response: Response): void {
  void response
    .clone()
    .text()
    .then((text) => {
      let body: MockResponseEnvelope | null = null;
      try {
        body = JSON.parse(text) as MockResponseEnvelope;
      } catch {
        body = null;
      }
      record.updatedAt = new Date().toISOString();
      record.completedAt = record.updatedAt;
      if (response.ok && body?.code === 0) {
        record.status = 'succeeded';
        record.resultStatus = response.status;
        record.result = body.data ?? null;
        record.message = typeof body.message === 'string' ? body.message : 'success';
      } else {
        record.status = 'failed';
        record.resultStatus =
          response.status >= 400
            ? response.status
            : typeof body?.code === 'number' && body.code >= 400
              ? body.code
              : 500;
        record.message = typeof body?.message === 'string' ? body.message : '命令执行失败';
        record.error = record.message;
      }
    })
    .catch((error: unknown) => {
      record.updatedAt = new Date().toISOString();
      record.completedAt = record.updatedAt;
      record.status = 'failed';
      record.resultStatus = 500;
      record.message = error instanceof Error ? error.message : String(error);
      record.error = record.message;
    });
}

export interface MockCommandExecution {
  readonly op: AnyOperation;
  readonly request: Request;
  readonly input: CommandRequestInput;
  run: () => Promise<Response>;
}

/**
 * 按生产 Command Kernel 语义执行 MSW JSON 写操作：
 * 标准 Idempotency-Key 校验、canonical request hash、重放 / 409 / 425 / 503，
 * 以及 durable 命令 202 Accepted + GET /api/commands/{id} 状态查询。
 */
export async function runMockCommand(execution: MockCommandExecution): Promise<Response> {
  const { op, request, input, run } = execution;
  const command = op.command;
  if (!command || op.kind !== 'json') return run();
  if (command.idempotency === 'natural' || command.idempotency === 'protocol') return run();
  if (command.execution !== 'sync' && command.execution !== 'durable') return run();

  let key: string;
  let canonical: string;
  try {
    key = resolveMockIdempotencyKey(op, input, request);
    canonical = canonicalInput(op, input);
  } catch (error) {
    if (error instanceof MockCommandError) return error.response;
    throw error;
  }

  const storageKey = `${command.type}|${key}`;

  if (command.execution === 'durable') {
    const existingId = durableKeyToId.get(storageKey);
    if (existingId) {
      const existing = durableCommands.get(existingId)!;
      if (existing.canonical !== canonical) {
        return commandError(409, COMMAND_ERROR_REASONS.keyConflict, '同一 Idempotency-Key 被用于不同请求');
      }
      return acceptedResponse(existing.id, existing.status, true);
    }
    const createdAt = new Date().toISOString();
    const record: DurableCommandRecord = {
      id: crypto.randomUUID(),
      commandType: command.type,
      canonical,
      status: 'pending',
      resultStatus: null,
      message: null,
      result: null,
      error: null,
      createdAt,
      updatedAt: createdAt,
      completedAt: null,
    };
    durableCommands.set(record.id, record);
    durableKeyToId.set(storageKey, record.id);
    const accepted = acceptedResponse(record.id, 'pending', false);
    Promise.resolve()
      .then(run)
      .then(
        (response) => {
          record.updatedAt = new Date().toISOString();
          settleDurableCommand(record, response);
        },
        (error: unknown) => {
          record.updatedAt = new Date().toISOString();
          record.completedAt = record.updatedAt;
          record.status = 'failed';
          record.resultStatus = 500;
          record.message = error instanceof Error ? error.message : String(error);
          record.error = record.message;
        },
      );
    return accepted;
  }

  if (syncInFlight.has(storageKey)) {
    return commandError(425, COMMAND_ERROR_REASONS.inProgress, '相同命令正在处理中，请稍后重试', 1);
  }
  const existing = syncCommands.get(storageKey);
  if (existing) {
    if (existing.canonical !== canonical) {
      return commandError(409, COMMAND_ERROR_REASONS.keyConflict, '同一 Idempotency-Key 被用于不同请求');
    }
    const replay = new Response(existing.body, {
      status: existing.status,
      headers: { 'content-type': 'application/json' },
    });
    return withHeaders(replay, { 'Command-Id': existing.commandId, 'Idempotency-Replayed': 'true' });
  }

  syncInFlight.add(storageKey);
  const timeoutMs = command.maxExecutionMs ?? COMMAND_DEFAULT_SYNC_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<Response>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(
        commandError(503, COMMAND_ERROR_REASONS.commandTimeout, `命令执行超过 ${timeoutMs}ms 预算，请稍后重试`, 1),
      );
    }, timeoutMs);
  });
  let response: Response;
  try {
    response = await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) syncInFlight.delete(storageKey);
  }
  if (timedOut) {
    syncInFlight.delete(storageKey);
    return response;
  }

  const commandId = crypto.randomUUID();
  const responseWithId = withHeaders(response, { 'Command-Id': commandId, 'Idempotency-Replayed': 'false' });
  const text = await response.clone().text();
  let parsed: { code?: unknown } | null = null;
  try {
    parsed = JSON.parse(text) as { code?: unknown };
  } catch {
    parsed = null;
  }
  if (response.ok && parsed?.code === 0) {
    syncCommands.set(storageKey, { canonical, commandId, status: response.status, body: text });
  }
  return responseWithId;
}
