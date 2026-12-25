import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { defineContract, op } from './contract';
import { isCommandTerminal } from './command';

const body = z.object({ name: z.string() });

describe('Command contract metadata', () => {
  it('carries command definition and validates sync budget', () => {
    const contract = defineContract('/api/command-meta-probe', {
      create: op.post('/', {
        summary: 'create',
        access: 'authenticated',
        body,
        response: body,
        command: { type: 'probe.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 1200 },
      }),
    });
    expect(contract.create.command).toMatchObject({
      type: 'probe.create',
      execution: 'sync',
      idempotency: 'required',
      maxExecutionMs: 1200,
    });
    expect(() =>
      op.post('/', {
        summary: 'create',
        access: 'authenticated',
        body,
        command: { type: 'probe.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 5000 },
      }),
    ).toThrow(/执行预算/);
  });

  it('rejects commands on GET and non-JSON idempotent responses', () => {
    expect(() =>
      op.get('/', {
        summary: 'get',
        access: 'authenticated',
        command: { type: 'probe.get', execution: 'sync', idempotency: 'natural' },
      }),
    ).toThrow(/GET/);
    expect(() =>
      op.post('/export', {
        summary: 'export',
        access: 'authenticated',
        kind: 'excel',
        command: { type: 'probe.export', execution: 'sync', idempotency: 'required' },
      }),
    ).toThrow(/JSON/);
  });

  it('identifies terminal command statuses', () => {
    expect(isCommandTerminal('pending')).toBe(false);
    expect(isCommandTerminal('running')).toBe(false);
    expect(isCommandTerminal('succeeded')).toBe(true);
    expect(isCommandTerminal('failed')).toBe(true);
    expect(isCommandTerminal('cancelled')).toBe(true);
  });
});
