/**
 * Command Kernel 共享协议：幂等键、canonical request hash 与命令元数据。
 *
 * 这些规则同时被服务端契约包装、OpenAPI、MSW 与测试引用，必须保持版本化：
 * `COMMAND_REQUEST_HASH_VERSION` 只在破坏性调整规范化规则时递增。
 */

import type { CommandIdempotencyReason } from './command-idempotency-policy';

export const COMMAND_IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const COMMAND_IDEMPOTENCY_KEY_HEADER_DISPLAY = 'Idempotency-Key';
export const COMMAND_REQUEST_HASH_VERSION = 1;

/** 明文输入 / 结果的默认硬上限（UTF-8 序列化后字节数）。 */
export const COMMAND_PAYLOAD_MAX_BYTES = 64 * 1024;
/** 全局绝对硬上限，不允许通过运行时配置无限放大。 */
export const COMMAND_ABSOLUTE_MAX_PAYLOAD_BYTES = 128 * 1024;

export const COMMAND_DEFAULT_SYNC_TIMEOUT_MS = 1500;
export const COMMAND_MAX_SYNC_TIMEOUT_MS = 2000;
/** durable 受理回调（accept）的总事务时间预算，防止 HTTP 线程被慢回调长期占用。 */
export const COMMAND_DURABLE_ACCEPT_TIMEOUT_MS = 2000;
export const COMMAND_LOCK_TIMEOUT_MS = 250;
export const COMMAND_DEFAULT_RETENTION_SECONDS = 24 * 60 * 60;
export const COMMAND_DURABLE_DEFAULT_RETENTION_SECONDS = 7 * 24 * 60 * 60;
/** 未声明幂等策略的 effect 默认只执行一次；只有显式声明 idempotent 的才允许自动重试。 */
export const COMMAND_EFFECT_DEFAULT_MAX_ATTEMPTS = 1;
export const COMMAND_EFFECT_IDEMPOTENT_DEFAULT_MAX_ATTEMPTS = 5;
export const COMMAND_EFFECT_MAX_ATTEMPTS_CAP = 10;
export const COMMAND_EFFECT_LEASE_MS = 60_000;
export const COMMAND_EFFECT_HEARTBEAT_MS = 15_000;
export const COMMAND_EFFECT_HANDLER_TIMEOUT_MS = 120_000;

export const COMMAND_SCOPE_MODES = ['tenant', 'platform', 'tenantless', 'system'] as const;
export type CommandScopeMode = (typeof COMMAND_SCOPE_MODES)[number];

export const COMMAND_EXECUTION_MODES = ['sync', 'durable'] as const;
export type CommandExecutionMode = (typeof COMMAND_EXECUTION_MODES)[number];

export const COMMAND_IDEMPOTENCY_MODES = ['required', 'derived', 'natural', 'protocol'] as const;
export type CommandIdempotencyMode = (typeof COMMAND_IDEMPOTENCY_MODES)[number];

export const COMMAND_EFFECT_RETRY_POLICIES = ['none', 'idempotent'] as const;
export type CommandEffectRetryPolicy = (typeof COMMAND_EFFECT_RETRY_POLICIES)[number];

export const COMMAND_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];

export const COMMAND_EFFECT_STATUSES = ['pending', 'leased', 'succeeded', 'dead'] as const;
export type CommandEffectStatus = (typeof COMMAND_EFFECT_STATUSES)[number];

export const COMMAND_ERROR_REASONS = {
  keyRequired: 'idempotency_key_required',
  keyInvalid: 'idempotency_key_invalid',
  keyConflict: 'idempotency_key_conflict',
  inProgress: 'idempotency_in_progress',
  commandTimeout: 'command_timeout',
  payloadTooLarge: 'command_payload_too_large',
  payloadCorrupt: 'command_payload_corrupt',
} as const;

export const COMMAND_TERMINAL_STATUSES = ['succeeded', 'failed'] as const;

export function isCommandTerminal(status: CommandStatus): boolean {
  return (COMMAND_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** 命令契约操作键：用于状态查询时找回原始响应 schema 与脱敏策略。 */
export function commandOperationKey(method: string, fullPath: string): string {
  return `${method.toUpperCase()} ${fullPath}`;
}

export interface CommandResourceRef {
  readonly type: string;
  readonly id: string | number;
}

export interface CommandDefinition {
  /** 稳定命令类型，例如 `payment.order.create` / `payment.order.create@POST /api/payment/orders` */
  readonly type: string;
  readonly execution: CommandExecutionMode;
  readonly idempotency: CommandIdempotencyMode;
  /** natural / protocol 的语义理由；缺省时必须登记在 COMMAND_IDEMPOTENCY_OPT_OUT_ALLOWLIST。 */
  readonly idempotencyReason?: CommandIdempotencyReason;
  /** 异步命令 / 派生 key 等需要从校验后的输入派生幂等键 */
  readonly deriveKey?: (input: unknown, context?: unknown) => string;
  /** 对校验后的输入做额外规范化（例如声明无序数组排序）后再计算 request hash */
  readonly canonicalize?: (input: unknown) => unknown;
  /** 命中重放时的保留时长（秒） */
  readonly retentionSeconds?: number;
  /** 同步命令的事务预算（毫秒），不得超过 COMMAND_MAX_SYNC_TIMEOUT_MS */
  readonly maxExecutionMs?: number;
}

/** 同步且要求客户端幂等键的写命令（默认使用同步事务预算上限）。 */
export function syncCommand(type: string, maxExecutionMs: number = COMMAND_MAX_SYNC_TIMEOUT_MS): CommandDefinition {
  return { type, execution: 'sync', idempotency: 'required', maxExecutionMs };
}

/** 同步且天然幂等的写命令（只读预览、multipart、协议/只读诊断）。 */
export function naturalSyncCommand(type: string, reason?: CommandIdempotencyReason): CommandDefinition {
  return { type, execution: 'sync', idempotency: 'natural', ...(reason ? { idempotencyReason: reason } : {}) };
}

/** 异步 durable 写命令（外部副作用由 Worker 执行）。 */
export function durableCommand(type: string): CommandDefinition {
  return { type, execution: 'durable', idempotency: 'required' };
}

export interface CommandRequestInput {
  readonly params?: unknown;
  readonly query?: unknown;
  readonly body?: unknown;
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._~-]{16,128}$/;
const MAX_CANONICAL_DEPTH = 64;

/** 校验客户端提供的标准 `Idempotency-Key`（16–128 位 URL 安全字符）。 */
export function isValidIdempotencyKey(value: string): boolean {
  return IDEMPOTENCY_KEY_RE.test(value);
}

/** 只用于校验客户端 key；未提供返回 null，格式非法抛错由调用方映射为 400。 */
export function normalizeIdempotencyKey(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!isValidIdempotencyKey(trimmed)) {
    throw new InvalidCommandKeyError();
  }
  return trimmed;
}

export class InvalidCommandKeyError extends Error {
  constructor() {
    super('Idempotency-Key 必须为 16–128 位 URL 安全字符');
    this.name = 'InvalidCommandKeyError';
  }
}

export class CommandCanonicalizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandCanonicalizationError';
  }
}

function canonicalizeValue(value: unknown, depth: number): unknown {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new CommandCanonicalizationError(`命令输入嵌套层级超过 ${MAX_CANONICAL_DEPTH}`);
  }
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') {
    if (!Number.isFinite(value as number)) {
      throw new CommandCanonicalizationError('命令输入包含非有限数字');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (type === 'undefined') {
    throw new CommandCanonicalizationError('命令输入包含未定义值');
  }
  if (type === 'bigint' || type === 'function' || type === 'symbol') {
    throw new CommandCanonicalizationError(`命令输入包含不支持的值类型：${type}`);
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, depth + 1));
  }
  if (type === 'object') {
    const prototype = Object.getPrototypeOf(value);
    // 跨 realm 的普通对象（如 iframe / VM / 外部解析器产生）其原型是另一份 Object.prototype，
    // 该原型的原型仍为 null；类实例与自定义原型链则至少还有一层原型。
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
      throw new CommandCanonicalizationError('命令输入只接受普通对象、数组与 JSON 标量');
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => [key, canonicalizeValue(item, depth + 1)] as const);
    return Object.fromEntries(entries);
  }
  throw new CommandCanonicalizationError(`命令输入包含不支持的值类型：${type}`);
}

/**
 * 规范化 JSON 值：递归对象键按 Unicode code point 排序、忽略 undefined 字段、保留 null、
 * 数组保持顺序（无序业务数组必须由命令 `canonicalize` 显式处理），-0 归一为 0，
 * 拒绝 NaN / Infinity / bigint / function / 非普通对象。
 */
export function canonicalizeCommandValue(value: unknown): unknown {
  return canonicalizeValue(value, 0);
}

function serializeCanonicalValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(serializeCanonicalValue).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${serializeCanonicalValue(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  throw new CommandCanonicalizationError('无法序列化规范化后的命令输入');
}

/** 规范化后的确定性 JSON 文本（服务端再用 SHA-256 生成 request_hash）。 */
export function serializeCanonicalCommandInput(commandType: string, input: CommandRequestInput): string {
  const normalized = canonicalizeCommandValue({
    commandType,
    ...(input.params !== undefined ? { params: input.params } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.body !== undefined ? { body: input.body } : {}),
  });
  return serializeCanonicalValue(normalized);
}

/** 仅用于展示 / 日志，不包含任何原始敏感输入。 */
export function commandScopeKey(input: {
  kind: 'user' | 'member' | 'open-app' | 'iot-device' | 'public' | 'system';
  tenantId: number | null;
  actorId?: string | number | null;
  extra?: string | null;
}): string {
  const tenant = input.tenantId === null ? 'platform' : String(input.tenantId);
  const actor = input.actorId === undefined || input.actorId === null ? 'anonymous' : String(input.actorId);
  const extra = input.extra ? `:${input.extra}` : '';
  return `${input.kind}:${tenant}:${actor}${extra}`;
}
