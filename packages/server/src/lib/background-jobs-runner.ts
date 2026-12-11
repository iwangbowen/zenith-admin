/**
 * 后台作业声明模块运行器（纯函数，无配置/日志依赖）：
 * 按清单顺序逐个执行声明模块；critical 模块失败立即中止并报整体失败，
 * 非 critical 模块失败只记录、继续其余模块，全部跑完后重试一轮。
 *
 * 超时用 Promise.race 实现：超时后尝试按失败计，但被放弃的异步操作可能仍在后台继续
 * （初始化类声明多为建表/登记，重复执行靠各 register 自身幂等兜底）；
 * 为避免超时后其 rejection 变成 unhandledRejection，附加一个空 catch 旁路。
 */
export interface BackgroundJobModule {
  name: string;
  /** 关键模块：失败即中止整个声明（后续模块不执行）并报整体失败 */
  critical?: boolean;
  run: () => Promise<void> | void;
}

export interface BackgroundModuleResult {
  name: string;
  critical: boolean;
  ok: boolean;
  /** 实际尝试次数（含首次） */
  attempts: number;
  durationMs: number;
  error?: string;
}

export interface BackgroundRunOutcome {
  /** 无 critical 失败时为 true（非 critical 的残余失败不阻断启动，但出现在 results 中） */
  ok: boolean;
  criticalFailure?: string;
  results: BackgroundModuleResult[];
}

export interface RunBackgroundOptions {
  /** 单模块单次尝试超时（毫秒）；0/未设置 = 不限 */
  timeoutMs?: number;
  /** 非 critical 模块额外重试次数，默认 1 */
  retries?: number;
  /** 每模块最终结果回调（调用方负责打日志/登记健康状态） */
  onResult?: (result: BackgroundModuleResult) => void;
}

async function runOnce(module: BackgroundJobModule, timeoutMs: number): Promise<void> {
  const attempt = Promise.resolve().then(() => module.run());
  // 旁路吞掉超时后迟到的 rejection，避免 unhandledRejection 兜底误杀进程
  attempt.catch(() => {});
  if (timeoutMs <= 0) {
    await attempt;
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      attempt,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`模块 ${module.name} 声明超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runBackgroundJobModules(
  modules: readonly BackgroundJobModule[],
  options: RunBackgroundOptions = {},
): Promise<BackgroundRunOutcome> {
  const timeoutMs = options.timeoutMs ?? 0;
  const retries = options.retries ?? 1;
  const results: BackgroundModuleResult[] = [];
  const byName = new Map<string, BackgroundModuleResult>();
  const pendingRetry: BackgroundJobModule[] = [];
  let criticalFailure: string | undefined;

  const execute = async (module: BackgroundJobModule, attemptNo: number): Promise<BackgroundModuleResult> => {
    const startedAt = Date.now();
    try {
      await runOnce(module, timeoutMs);
      return { name: module.name, critical: module.critical ?? false, ok: true, attempts: attemptNo, durationMs: Date.now() - startedAt };
    } catch (err) {
      return {
        name: module.name,
        critical: module.critical ?? false,
        ok: false,
        attempts: attemptNo,
        durationMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  for (const module of modules) {
    const result = await execute(module, 1);
    byName.set(module.name, result);
    results.push(result);
    if (!result.ok && result.critical) {
      criticalFailure = module.name;
      break;
    }
    if (!result.ok) pendingRetry.push(module);
  }

  if (!criticalFailure) {
    for (let round = 0; round < retries && pendingRetry.length; round++) {
      const stillFailing: BackgroundJobModule[] = [];
      for (const module of pendingRetry) {
        const prev = byName.get(module.name)!;
        const result = await execute(module, prev.attempts + 1);
        result.durationMs += prev.durationMs;
        byName.set(module.name, result);
        const idx = results.findIndex((r) => r.name === module.name);
        if (idx >= 0) results[idx] = result;
        if (!result.ok) stillFailing.push(module);
      }
      pendingRetry.length = 0;
      pendingRetry.push(...stillFailing);
    }
  }

  for (const result of results) options.onResult?.(result);
  return { ok: !criticalFailure, criticalFailure, results };
}
