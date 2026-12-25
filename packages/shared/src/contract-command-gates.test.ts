import { describe, expect, it } from 'vitest';
import baseline from './command-coverage-baseline.json';
import { listAllOperations } from './contracts';

const operations = listAllOperations();
const writeOperations = operations.filter(({ op }) => op.method !== 'get');
const identifier = (op: (typeof operations)[number]['op']) => `${op.method.toUpperCase()} ${op.fullPath}`;

describe('Command Kernel 契约门禁', () => {
  it('新增写接口必须声明 command，历史清单只允许缩小', () => {
    const missing = writeOperations
      .filter(({ op }) => !op.command)
      .map(({ op }) => identifier(op))
      .sort();
    const baselineOps = [...baseline.operations].sort();
    expect(new Set(baselineOps).size).toBe(baselineOps.length);
    const stale = baselineOps.filter((entry) => !missing.includes(entry));
    expect(stale, '已接入 Command 或已删除的接口仍留在历史清单中，请从 baseline 移除').toEqual([]);
    expect(missing, '以下写接口尚未声明 command').toEqual(baselineOps);
  });

  it('已声明的 command 元数据满足执行模式与幂等语义约束', () => {
    for (const { op } of operations) {
      if (!op.command) continue;
      expect(op.method, `${identifier(op)} GET 不应声明 command`).not.toBe('get');
      expect(op.command.type.trim()).not.toBe('');
      if (op.command.execution === 'sync') {
        expect(op.command.maxExecutionMs ?? 1500, `${identifier(op)} 同步预算`).toBeLessThanOrEqual(2000);
      }
      if (op.command.idempotency === 'required' || op.command.idempotency === 'derived') {
        expect(op.kind, `${identifier(op)} 幂等 Command 仅支持 JSON`).toBe('json');
      }
      expect(['required', 'derived', 'natural', 'protocol']).toContain(op.command.idempotency);
    }
  });
});
