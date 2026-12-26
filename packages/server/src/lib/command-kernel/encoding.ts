import { createHash } from 'node:crypto';
import {
  COMMAND_ABSOLUTE_MAX_PAYLOAD_BYTES,
  COMMAND_PAYLOAD_MAX_BYTES,
  COMMAND_ERROR_REASONS,
  canonicalizeCommandValue,
  serializeCanonicalCommandInput,
  type CommandRequestInput,
} from '@zenith/shared/core';
import { decryptFieldBytes, encryptFieldBytes } from '../encryption';
import { CommandKernelError, commandPayloadTooLargeError } from './errors';

export function commandPayloadContext(kind: 'result' | 'effect', commandId: string, effectKey?: string): string {
  return effectKey ? `command:${commandId}:effect:${effectKey}` : `command:${commandId}:${kind}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hashIdempotencyKey(key: string): string {
  return sha256Hex(key);
}

export function hashCommandRequest(
  commandType: string,
  input: CommandRequestInput,
  canonicalize?: (input: unknown) => unknown,
): { requestHash: string; canonical: string } {
  const normalizedInput = canonicalize ? (canonicalize({ ...input }) as CommandRequestInput) : input;
  const canonical = serializeCanonicalCommandInput(commandType, normalizedInput);
  return { requestHash: sha256Hex(canonical), canonical };
}

export function canonicalJson(value: unknown): string {
  const canonical = canonicalizeCommandValue(value);
  return JSON.stringify(canonical);
}

/**
 * 校验明文载荷大小：默认 64KB；如命令显式配置更大例外，也绝不突破 128KB 绝对上限。
 */
export function resolvePayloadLimit(maxBytes?: number): number {
  if (maxBytes === undefined) return COMMAND_PAYLOAD_MAX_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return COMMAND_PAYLOAD_MAX_BYTES;
  return Math.min(Math.floor(maxBytes), COMMAND_ABSOLUTE_MAX_PAYLOAD_BYTES);
}

export function assertPayloadLimit(bytes: number, label: '输入' | '结果' | '副作用', maxBytes?: number): void {
  if (bytes > resolvePayloadLimit(maxBytes)) throw commandPayloadTooLargeError(label);
}

export function serializePayloadForStorage(
  value: unknown,
  label: '输入' | '结果' | '副作用',
  maxBytes?: number,
): string {
  const serialized = JSON.stringify(value === undefined ? null : value);
  if (serialized === undefined) throw new Error(`无法序列化命令${label}`);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  assertPayloadLimit(bytes, label, maxBytes);
  return serialized;
}

export function encryptJsonPayload(
  value: unknown,
  label: '输入' | '结果' | '副作用',
  context: string,
  maxBytes?: number,
): {
  encrypted: Buffer;
  plaintext: string;
  bytes: number;
} {
  const plaintext = serializePayloadForStorage(value, label, maxBytes);
  const bytes = Buffer.byteLength(plaintext, 'utf8');
  const encrypted = encryptFieldBytes(plaintext, context);
  return { encrypted, plaintext, bytes };
}

export function decryptJsonPayload<T>(encrypted: Buffer | null | undefined, context: string): T | null {
  if (encrypted == null) return null;
  try {
    const plaintext = decryptFieldBytes(encrypted, context);
    return JSON.parse(plaintext) as T;
  } catch (error) {
    throw new CommandKernelError(
      500,
      `命令载荷解密失败：${error instanceof Error ? error.message : String(error)}`,
      COMMAND_ERROR_REASONS.payloadCorrupt,
    );
  }
}

/** 结果快照超过大小上限时返回 null，由调用方记录降级结果，绝不回滚已完成的副作用。 */
export function tryEncryptJsonPayload(
  value: unknown,
  label: '结果',
  context: string,
  maxBytes?: number,
): { encrypted: Buffer; bytes: number } | null {
  try {
    const payload = encryptJsonPayload(value, label, context, maxBytes);
    return { encrypted: payload.encrypted, bytes: payload.bytes };
  } catch (error) {
    if (error instanceof CommandKernelError && error.reason === COMMAND_ERROR_REASONS.payloadTooLarge) return null;
    throw error;
  }
}
