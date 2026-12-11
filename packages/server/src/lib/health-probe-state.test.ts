import { beforeEach, describe, expect, it, vi } from 'vitest';

type HealthProbeState = typeof import('./health-probe-state');

let state: HealthProbeState;

beforeEach(async () => {
  vi.resetModules();
  state = await import('./health-probe-state');
});

const moduleHealth = (name: string, ok: boolean, critical = false) => ({ name, critical, ok, attempts: 1 });

describe('backgroundJobsHealth', () => {
  it('未登记任何模块时按降级处理（声明尚未执行或已中断）', () => {
    expect(state.backgroundJobsHealth()).toBe('degraded');
  });

  it('全部模块成功时为 ok', () => {
    state.recordBackgroundModule(moduleHealth('pg-boss-init', true, true));
    state.recordBackgroundModule(moduleHealth('drive-tasks', true));
    expect(state.backgroundJobsHealth()).toBe('ok');
  });

  it('非 critical 残余失败为 degraded', () => {
    state.recordBackgroundModule(moduleHealth('pg-boss-init', true, true));
    state.recordBackgroundModule(moduleHealth('drive-tasks', false));
    expect(state.backgroundJobsHealth()).toBe('degraded');
  });

  it('任一 critical 失败为 error，且优先级高于非 critical 降级', () => {
    state.recordBackgroundModule(moduleHealth('pg-boss-init', false, true));
    state.recordBackgroundModule(moduleHealth('drive-tasks', false));
    expect(state.backgroundJobsHealth()).toBe('error');
  });

  it('重试成功覆盖原失败记录后恢复 ok，attempts 保留', () => {
    state.recordBackgroundModule({ ...moduleHealth('drive-tasks', false), attempts: 1, error: 'boom' });
    expect(state.backgroundJobsHealth()).toBe('degraded');
    state.recordBackgroundModule({ ...moduleHealth('drive-tasks', true), attempts: 2 });
    expect(state.backgroundJobsHealth()).toBe('ok');
    expect(state.getBackgroundModuleHealth()).toEqual([
      { name: 'drive-tasks', critical: false, ok: true, attempts: 2 },
    ]);
  });
});

describe('applicationStartupReady', () => {
  it('默认未就绪，标记后恒为就绪', () => {
    expect(state.isApplicationStartupReady()).toBe(false);
    state.markApplicationStartupReady();
    expect(state.isApplicationStartupReady()).toBe(true);
  });
});
