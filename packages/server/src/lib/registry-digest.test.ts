import { describe, expect, it } from 'vitest';
import { computeRegistryDigest } from './registry-digest';

const base = {
  version: '3.78.0',
  modules: [
    { name: 'pg-boss-init', critical: true, ok: true },
    { name: 'cms-tasks', critical: false, ok: true },
  ],
  taskTypes: ['cms-publish-build', 'export'],
};

describe('computeRegistryDigest', () => {
  it('相同输入摘要稳定，输入顺序不影响摘要', () => {
    const a = computeRegistryDigest(base);
    const b = computeRegistryDigest({
      version: base.version,
      modules: [...base.modules].reverse(),
      taskTypes: [...base.taskTypes].reverse(),
    });
    expect(b).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('版本/模块成败/任务类型任一变化都改变摘要', () => {
    const a = computeRegistryDigest(base);
    expect(computeRegistryDigest({ ...base, version: '3.79.0' })).not.toBe(a);
    expect(
      computeRegistryDigest({
        ...base,
        modules: [
          { name: 'pg-boss-init', critical: true, ok: true },
          { name: 'cms-tasks', critical: false, ok: false },
        ],
      }),
    ).not.toBe(a);
    expect(computeRegistryDigest({ ...base, taskTypes: [...base.taskTypes, 'extra'] })).not.toBe(a);
  });
});
