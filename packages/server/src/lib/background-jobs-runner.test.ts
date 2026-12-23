import { describe, expect, it, vi } from 'vitest';
import { runBackgroundJobModules, type BackgroundJobModule } from './background-jobs-runner';

const mod = (name: string, run: BackgroundJobModule['run'], critical = false): BackgroundJobModule => ({
  name,
  critical,
  run,
});

describe('runBackgroundJobModules', () => {
  it('全部成功：ok=true，每模块尝试 1 次', async () => {
    const outcome = await runBackgroundJobModules([mod('a', () => {}), mod('b', async () => {})]);
    expect(outcome.ok).toBe(true);
    expect(outcome.results.map((r) => [r.name, r.ok, r.attempts])).toEqual([
      ['a', true, 1],
      ['b', true, 1],
    ]);
  });

  it('非 critical 失败：继续执行其余模块，整体仍 ok，重试一轮后成功计 attempts=2', async () => {
    let calls = 0;
    const flaky = mod('flaky', () => {
      calls++;
      if (calls === 1) throw new Error('boom');
    });
    const after = vi.fn();
    const outcome = await runBackgroundJobModules([flaky, mod('after', after)]);
    expect(outcome.ok).toBe(true);
    expect(after).toHaveBeenCalledTimes(1);
    const flakyResult = outcome.results.find((r) => r.name === 'flaky')!;
    expect(flakyResult).toMatchObject({ ok: true, attempts: 2 });
  });

  it('非 critical 持续失败：整体 ok=true，失败结果保留 error', async () => {
    const outcome = await runBackgroundJobModules([
      mod('bad', () => {
        throw new Error('nope');
      }),
      mod('good', () => {}),
    ]);
    expect(outcome.ok).toBe(true);
    expect(outcome.results.find((r) => r.name === 'bad')).toMatchObject({ ok: false, attempts: 2, error: 'nope' });
    expect(outcome.results.find((r) => r.name === 'good')?.ok).toBe(true);
  });

  it('critical 失败：立即中止，后续模块不执行，ok=false', async () => {
    const after = vi.fn();
    const outcome = await runBackgroundJobModules([
      mod(
        'core',
        () => {
          throw new Error('core down');
        },
        true,
      ),
      mod('after', after),
    ]);
    expect(outcome.ok).toBe(false);
    expect(outcome.criticalFailure).toBe('core');
    expect(after).not.toHaveBeenCalled();
    expect(outcome.results).toHaveLength(1);
  });

  it('超时按失败计且不触发未处理拒绝', async () => {
    const slow = mod('slow', async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const outcome = await runBackgroundJobModules([slow, mod('fast', () => {})], { timeoutMs: 10, retries: 0 });
    expect(outcome.results.find((r) => r.name === 'slow')?.ok).toBe(false);
    expect(outcome.results.find((r) => r.name === 'slow')?.error).toContain('超时');
    expect(outcome.results.find((r) => r.name === 'fast')?.ok).toBe(true);
  });

  it('onResult 对每个模块最终结果各回调一次', async () => {
    const seen: string[] = [];
    await runBackgroundJobModules(
      [
        mod('a', () => {
          throw new Error('x');
        }),
      ],
      { onResult: (r) => seen.push(r.name) },
    );
    expect(seen).toEqual(['a']);
  });

  it('retries 控制额外轮次，attempts 跨轮累计', async () => {
    const outcome = await runBackgroundJobModules(
      [
        mod('bad', () => {
          throw new Error('nope');
        }),
      ],
      { retries: 2 },
    );
    expect(outcome.results[0]).toMatchObject({ ok: false, attempts: 3 });
  });

  it('超时后模块迟到 reject 不产生未处理拒绝', async () => {
    const lateReject = mod(
      'late-reject',
      () =>
        new Promise<void>((_, reject) => {
          setTimeout(() => reject(new Error('late boom')), 30);
        }),
    );
    const outcome = await runBackgroundJobModules([lateReject], { timeoutMs: 5, retries: 0 });
    expect(outcome.results[0]).toMatchObject({ ok: false });
    // 留出被放弃尝试的 reject 时间；未处理拒绝会被 Vitest 判为失败。
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});
