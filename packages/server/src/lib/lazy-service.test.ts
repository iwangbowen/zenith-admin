import { describe, expect, it, vi } from 'vitest';
import { lazyService } from './lazy-service';

describe('lazyService', () => {
  it('does not load the module until first call and reuses the module promise', async () => {
    const list = vi.fn(async (value: number) => value * 2);
    const load = vi.fn(async () => ({ list }));
    const service = lazyService(load);

    expect(load).not.toHaveBeenCalled();
    await expect(service.list(2)).resolves.toBe(4);
    await expect(service.list(3)).resolves.toBe(6);
    expect(load).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('rejects when the loaded module lacks the export', async () => {
    const service = lazyService(async () => ({} as { missing: () => Promise<number> }));
    await expect(service.missing()).rejects.toThrow('lazyService: export "missing" 不是函数');
  });
});
