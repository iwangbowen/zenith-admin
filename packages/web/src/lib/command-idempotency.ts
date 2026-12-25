import {
  COMMAND_IDEMPOTENCY_KEY_HEADER,
  COMMAND_IDEMPOTENCY_KEY_HEADER_DISPLAY,
  stableStringify,
  type AnyOperation,
} from '@zenith/shared/core';

export interface IntentKeyState {
  current: { signature: string; key: string } | null;
}

type HeaderInput = HeadersInit | Record<string, unknown> | undefined;

export function operationRequiresIdempotencyKey(op: AnyOperation): boolean {
  return op.method !== 'get' && op.command?.idempotency === 'required';
}

function headerScalar(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function headerValue(input: HeaderInput, name: string): string | null {
  if (!input) return null;
  if (input instanceof Headers) return input.get(name);
  if (Array.isArray(input)) {
    const found = input.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return found ? headerScalar(found[1]) : null;
  }
  const record = input as Record<string, unknown>;
  const key = Object.keys(record).find((item) => item.toLowerCase() === name.toLowerCase());
  return key ? headerScalar(record[key]) : null;
}

export function hasIdempotencyKeyHeader(headers: HeaderInput): boolean {
  return Boolean(headerValue(headers, COMMAND_IDEMPOTENCY_KEY_HEADER)?.trim());
}

/** 生成稳定的“用户意图”指纹：同一表单内容在错误重试时视为同一意图。 */
export function commandIntentSignature(input: unknown): string {
  try {
    return stableStringify(input);
  } catch {
    return 'unserializable-input';
  }
}

/**
 * 一次用户提交意图生成一个 Idempotency-Key：
 * - 同一输入在错误 / 网络重试时复用同一个 key；
 * - 输入发生变化（用户修改表单）时生成新 key；
 * - 成功后由调用方调用 `clearIntentKey()`，下一次提交重新生成。
 */
export function resolveIntentIdempotencyKey(
  op: AnyOperation,
  input: ({ headers?: HeaderInput } & Record<string, unknown>) | undefined,
  state: IntentKeyState,
): string | undefined {
  if (!operationRequiresIdempotencyKey(op)) return undefined;
  const provided = headerValue(input?.headers, COMMAND_IDEMPOTENCY_KEY_HEADER);
  if (provided?.trim()) return provided.trim();
  const signature = commandIntentSignature(input ?? {});
  if (state.current?.signature === signature) return state.current.key;
  const key = crypto.randomUUID();
  state.current = { signature, key };
  return key;
}

export function clearIntentIdempotencyKey(state: IntentKeyState): void {
  state.current = null;
}

/** 把意图 key 合并进请求选项；已有的 Idempotency-Key 优先保留。 */
export function withIntentIdempotencyKey<T extends { headers?: HeadersInit }>(
  options: T | undefined,
  key: string | undefined,
): T | undefined {
  if (!key) return options;
  if (hasIdempotencyKeyHeader(options?.headers)) return options;
  const headers = new Headers(options?.headers);
  headers.set(COMMAND_IDEMPOTENCY_KEY_HEADER_DISPLAY, key);
  return { ...(options ?? {}), headers } as unknown as T;
}

/** 在参数输入上合并 headers 时保持契约 headers 语义；仅用于请求层自动补齐标准幂等头。 */
export function attachIdempotencyKeyToInput<T extends { headers?: Record<string, unknown> }>(
  input: T | undefined,
  key: string | undefined,
): T | undefined {
  if (!key) return input;
  if (hasIdempotencyKeyHeader(input?.headers)) return input;
  const headers = new Headers();
  for (const [name, value] of Object.entries(input?.headers ?? {})) {
    const scalar = headerScalar(value);
    if (scalar !== null) headers.set(name, scalar);
  }
  headers.set(COMMAND_IDEMPOTENCY_KEY_HEADER_DISPLAY, key);
  return { ...(input ?? {}), headers } as unknown as T;
}
