import { createHash } from 'node:crypto';
import {
  COMMAND_ABSOLUTE_MAX_PAYLOAD_BYTES,
  canonicalizeCommandValue,
  serializeCanonicalCommandInput,
  type CommandRequestInput,
} from '@zenith/shared/core';
import { decryptField, encryptField } from '../encryption';
import { commandPayloadTooLargeError } from './errors';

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

export function assertPayloadLimit(bytes: number, label: '输入' | '结果' | '副作用'): void {
  if (bytes > COMMAND_ABSOLUTE_MAX_PAYLOAD_BYTES) throw commandPayloadTooLargeError(label);
}

export function serializePayloadForStorage(value: unknown, label: '输入' | '结果' | '副作用'): string {
  const serialized = JSON.stringify(value === undefined ? null : value);
  if (serialized === undefined) throw new Error(`无法序列化命令${label}`);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  assertPayloadLimit(bytes, label);
  return serialized;
}

export function encryptJsonPayload(
  value: unknown,
  label: '输入' | '结果' | '副作用',
): {
  encrypted: string;
  plaintext: string;
  bytes: number;
} {
  const plaintext = serializePayloadForStorage(value, label);
  const bytes = Buffer.byteLength(plaintext, 'utf8');
  const encrypted = encryptField(plaintext);
  if (!encrypted) throw new Error(`命令${label}加密失败`);
  return { encrypted, plaintext, bytes };
}

export function decryptJsonPayload<T>(encrypted: string | null | undefined): T | null {
  if (!encrypted) return null;
  const plaintext = decryptField(encrypted);
  if (plaintext == null) return null;
  return JSON.parse(plaintext) as T;
}

export function parseEncryptedPayload<T>(encrypted: string | null | undefined): T | null {
  return decryptJsonPayload<T>(encrypted);
}
