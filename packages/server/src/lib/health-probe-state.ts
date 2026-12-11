let applicationStartupReady = false;

/** True only after background declarations completed without a critical failure. */
export function isApplicationStartupReady(): boolean {
  return applicationStartupReady;
}

/** Called by the process bootstrap after all registries are declared and sealed. */
export function markApplicationStartupReady(): void {
  applicationStartupReady = true;
}

// ─── 后台作业声明模块健康（② Phase 1A：按域隔离后逐模块登记，健康端点据此暴露残余失败）───

export interface BackgroundModuleHealth {
  name: string;
  critical: boolean;
  ok: boolean;
  attempts: number;
  error?: string;
}

const backgroundModules = new Map<string, BackgroundModuleHealth>();

export function recordBackgroundModule(result: BackgroundModuleHealth): void {
  backgroundModules.set(result.name, { ...result });
}

export function getBackgroundModuleHealth(): BackgroundModuleHealth[] {
  return [...backgroundModules.values()].map((m) => ({ ...m }));
}

/**
 * 后台作业声明健康：无任何模块登记（声明尚未执行）= degraded；
 * 任一 critical 失败 = error；任一非 critical 残余失败 = degraded；全 ok = ok。
 */
export function backgroundJobsHealth(): 'ok' | 'degraded' | 'error' {
  if (backgroundModules.size === 0) return 'degraded';
  let degraded = false;
  for (const m of backgroundModules.values()) {
    if (m.ok) continue;
    if (m.critical) return 'error';
    degraded = true;
  }
  return degraded ? 'degraded' : 'ok';
}
