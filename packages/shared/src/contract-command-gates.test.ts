import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { listAllOperations } from './contracts';
import { chatWebhookPublicContract } from './chat';
import {
  COMMAND_IDEMPOTENCY_OPT_OUT_ALLOWLIST,
  COMMAND_IDEMPOTENCY_OPT_OUT_REASONS,
} from './core/command-idempotency-policy';
import { multipart, op } from './core/contract';

const operations = listAllOperations();
const writeOperations = operations.filter(({ op: operation }) => operation.method !== 'get');
const identifier = (operation: (typeof operations)[number]['op']) =>
  `${operation.method.toUpperCase()} ${operation.fullPath}`;

describe('Command Kernel 契约门禁', () => {
  it('所有写接口必须声明 command', () => {
    const missing = writeOperations
      .filter(({ op: operation }) => !operation.command)
      .map(({ op: operation }) => identifier(operation))
      .sort();
    expect(missing, '以下写接口尚未声明 command').toEqual([]);
  });

  it('已声明的 command 元数据满足执行模式与幂等语义约束', () => {
    for (const { op: operation } of operations) {
      if (!operation.command) continue;
      expect(operation.method, `${identifier(operation)} GET 不应声明 command`).not.toBe('get');
      expect(operation.command.type.trim()).not.toBe('');
      if (operation.command.execution === 'sync') {
        expect(operation.command.maxExecutionMs ?? 1500, `${identifier(operation)} 同步预算`).toBeLessThanOrEqual(2000);
      }
      if (operation.command.idempotency === 'required' || operation.command.idempotency === 'derived') {
        expect(operation.kind, `${identifier(operation)} 幂等 Command 仅支持 JSON`).toBe('json');
      }
      expect(['required', 'derived', 'natural', 'protocol']).toContain(operation.command.idempotency);
    }
  });

  it('natural/protocol 必须提供明确语义理由或登记在 allowlist', () => {
    expect(() =>
      op.post('/natural-probe', {
        summary: 'natural probe',
        access: 'authenticated',
        command: { type: 'probe.natural.unlisted', execution: 'sync', idempotency: 'natural' },
      }),
    ).toThrow(/idempotencyReason/);
    expect(() =>
      op.post('/natural-probe', {
        summary: 'natural probe',
        access: 'authenticated',
        command: {
          type: 'probe.natural.explicit',
          execution: 'sync',
          idempotency: 'natural',
          idempotencyReason: 'read-only-query',
        },
      }),
    ).not.toThrow();
    expect(() =>
      op.post('/multipart-probe', {
        summary: 'multipart probe',
        access: 'authenticated',
        body: multipart(z.object({ meta: z.string() })),
        command: {
          type: 'probe.multipart.unlisted',
          execution: 'sync',
          idempotency: 'natural',
          idempotencyReason: 'read-only-query',
        },
      }),
    ).toThrow(/multipart/);
    expect(() =>
      op.post('/durable-probe', {
        summary: 'durable natural probe',
        access: 'authenticated',
        body: z.object({ name: z.string() }),
        command: {
          type: 'probe.durable.natural',
          execution: 'durable',
          idempotency: 'natural',
          idempotencyReason: 'read-only-query',
        },
      }),
    ).toThrow(/durable/);
    expect(chatWebhookPublicContract.ingest.command?.idempotency).toBe('required');
  });

  it('每个 natural/protocol 接口都有合法理由且公开聊天 Webhook 不在白名单', () => {
    const missing: string[] = [];
    for (const { op: operation } of operations) {
      const command = operation.command;
      if (!command || (command.idempotency !== 'natural' && command.idempotency !== 'protocol')) continue;
      const reason = command.idempotencyReason ?? COMMAND_IDEMPOTENCY_OPT_OUT_ALLOWLIST[command.type];
      if (!reason || !(COMMAND_IDEMPOTENCY_OPT_OUT_REASONS as readonly string[]).includes(reason)) {
        missing.push(`${identifier(operation)} (${command.type})`);
      }
    }
    expect(missing).toEqual([]);
    expect(COMMAND_IDEMPOTENCY_OPT_OUT_ALLOWLIST['public.chat.webhook.token.post']).toBeUndefined();
  });
});
