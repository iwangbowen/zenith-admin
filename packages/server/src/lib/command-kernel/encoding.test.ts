import { describe, expect, it } from 'vitest';
import {
  decryptJsonPayload,
  encryptJsonPayload,
  hashCommandRequest,
  hashIdempotencyKey,
  serializePayloadForStorage,
} from './encoding';
import { CommandKernelError, commandConflictError, commandInProgressError } from './errors';
import { dbScopeForStoredCommand } from './context';

describe('Command Kernel encoding', () => {
  it('hashes canonical requests deterministically', () => {
    const left = hashCommandRequest('demo.create', { params: { id: 1 }, body: { a: 1, b: 2 } });
    const right = hashCommandRequest('demo.create', { body: { b: 2, a: 1 }, params: { id: 1 } });
    expect(left.requestHash).toHaveLength(64);
    expect(left.requestHash).toBe(right.requestHash);
    expect(hashCommandRequest('demo.create', { params: { id: 1 }, body: { a: 1, b: 3 } }).requestHash).not.toBe(
      left.requestHash,
    );
  });

  it('applies command canonicalize before hashing', () => {
    const unordered = hashCommandRequest('demo.create', { body: { ids: [2, 1] } }, (input) => {
      const body = (input as { body?: { ids?: number[] } }).body;
      return { ...(input as object), body: { ids: [...(body?.ids ?? [])].sort((a, b) => a - b) } };
    });
    const ordered = hashCommandRequest('demo.create', { body: { ids: [1, 2] } });
    expect(unordered.requestHash).toBe(ordered.requestHash);
  });

  it('encrypts and decrypts JSON payloads with AAD context and size limits', () => {
    const encrypted = encryptJsonPayload({ orderNo: 'P001', items: [1, 2] }, '输入', 'command:c1:result');
    expect(encrypted.bytes).toBeGreaterThan(0);
    expect(encrypted.encrypted.toString('utf8')).not.toContain('P001');
    expect(decryptJsonPayload(encrypted.encrypted, 'command:c1:result')).toEqual({ orderNo: 'P001', items: [1, 2] });
    expect(() => decryptJsonPayload(encrypted.encrypted, 'command:c2:result')).toThrow(
      expect.objectContaining({ status: 500, reason: 'command_payload_corrupt' }),
    );
    expect(() => decryptJsonPayload(Buffer.from('not-valid-ciphertext'), 'command:c1:result')).toThrow(
      expect.objectContaining({ status: 500, reason: 'command_payload_corrupt' }),
    );
    expect(decryptJsonPayload(null, 'command:c1:result')).toBeNull();
  });

  it('rejects oversized payloads', () => {
    expect(() => serializePayloadForStorage('x'.repeat(128 * 1024 + 1), '结果')).toThrow(CommandKernelError);
  });

  it('enforces the default 64KB payload limit and caps exceptions at 128KB', () => {
    // JSON string adds two quote characters, so max raw string is 64KB - 2 bytes.
    expect(() => serializePayloadForStorage('x'.repeat(64 * 1024 - 2), '结果')).not.toThrow();
    expect(() => serializePayloadForStorage('x'.repeat(64 * 1024 - 1), '结果')).toThrow(CommandKernelError);
    expect(() => serializePayloadForStorage('x'.repeat(80 * 1024), '结果', 128 * 1024)).not.toThrow();
    expect(() => serializePayloadForStorage('x'.repeat(100 * 1024), '结果', 1024 * 1024)).not.toThrow();
    expect(() => serializePayloadForStorage('x'.repeat(129 * 1024), '结果', 1024 * 1024)).toThrow(CommandKernelError);
  });

  it('hashes idempotency keys with SHA-256', () => {
    expect(hashIdempotencyKey('payment-order-0001')).toHaveLength(64);
    expect(hashIdempotencyKey('payment-order-0001')).not.toBe(hashIdempotencyKey('payment-order-0002'));
  });

  it('derives database scopes from explicit stored scope modes', () => {
    expect(dbScopeForStoredCommand('tenant', 7)).toEqual({ mode: 'tenant', tenantId: 7 });
    expect(dbScopeForStoredCommand('platform', null)).toEqual({ mode: 'platform' });
    expect(dbScopeForStoredCommand('tenantless', null)).toEqual({ mode: 'tenantless' });
    expect(dbScopeForStoredCommand('system', null)).toEqual({ mode: 'system', reason: 'stored-command' });
    expect(() => dbScopeForStoredCommand('tenant', null)).toThrow();
  });

  it('exposes structured command errors', () => {
    expect(commandConflictError()).toMatchObject({ status: 409, reason: 'idempotency_key_conflict' });
    expect(commandInProgressError()).toMatchObject({ status: 425, reason: 'idempotency_in_progress' });
    expect(commandInProgressError().toBody()).toMatchObject({ code: 425, reason: 'idempotency_in_progress' });
  });
});
