import { resolveWebTelemetryConfig, type TelemetryEntry } from './telemetry-config';
import type { FrontendErrorTelemetryInput, TelemetryRouterLike, WebTelemetryRuntime } from './telemetry-types';

const config = resolveWebTelemetryConfig();

let runtime: WebTelemetryRuntime | null = null;
let initPromise: Promise<void> | null = null;
const pendingRouters: TelemetryRouterLike[] = [];

export function isWebTelemetryEnabled(): boolean {
  return config.enabled;
}

export function registerTelemetryRouter(router: TelemetryRouterLike): void {
  if (!config.enabled) return;
  if (runtime) runtime.instrumentRouter(router);
  else pendingRouters.push(router);
}

/**
 * 初始化浏览器 OpenTelemetry。默认关闭时不加载任何 SDK 模块；
 * 开启时动态加载运行时并挂载 fetch / 路由 / 错误 / Web Vitals 采集。
 */
export async function initWebTelemetry(options: {
  entry: TelemetryEntry;
  captureGlobalErrors?: boolean;
}): Promise<void> {
  if (!config.enabled) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mod = await import('./telemetry/runtime');
      const created = mod.createWebTelemetryRuntime({
        ...config,
        entry: options.entry,
        runtime: globalThis.window?.electronAPI?.isElectron ? 'electron' : 'web',
        captureGlobalErrors: options.captureGlobalErrors ?? false,
      });
      runtime = created;
      for (const router of pendingRouters.splice(0)) created.instrumentRouter(router);
    } catch {
      runtime = null;
    }
  })();
  return initPromise;
}

export function captureWebTelemetryError(input: FrontendErrorTelemetryInput): void {
  if (!config.enabled) return;
  runtime?.recordError(input);
}
