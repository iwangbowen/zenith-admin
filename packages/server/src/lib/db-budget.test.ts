import { describe, expect, it } from 'vitest';
import { computeDbConnectionBudget } from './db-budget';

const base = { business: 20, pgboss: 6, mastraStorage: 10, mastraVector: 5, mastraObservability: 20, listen: 2 };

describe('computeDbConnectionBudget', () => {
  it('汇总六类连接池（全量计入 Mastra 懒池）', () => {
    const budget = computeDbConnectionBudget(base, 100);
    expect(budget.total).toBe(63);
    expect(budget.level).toBe('ok');
  });

  it('超过 80% 为 warn，超过 100% 为 error', () => {
    expect(computeDbConnectionBudget(base, 70).level).toBe('warn');
    expect(computeDbConnectionBudget({ ...base, business: 60 }, 100).level).toBe('error');
  });

  it('pgMaxConnections 为 0 时 ratio 为 0（不误报）', () => {
    expect(computeDbConnectionBudget(base, 0).ratio).toBe(0);
  });
});
