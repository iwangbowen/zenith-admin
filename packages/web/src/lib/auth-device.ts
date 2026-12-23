import type { LoginResponse, LoginResult } from '@zenith/shared/identity';

const DEVICE_ID_KEY = 'zenith_device_id';

export function getDeviceId(): string {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const value = crypto.randomUUID();
  localStorage.setItem(DEVICE_ID_KEY, value);
  return value;
}

export function isLoginResponse(data: LoginResult): data is LoginResponse {
  return 'token' in data;
}

export function collectDeviceInfo(): Record<string, unknown> | undefined {
  try {
    const screen = window.screen;
    const nav = navigator as Navigator & { deviceMemory?: number };
    let gpu: string | undefined;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl');
      if (gl) {
        const ext = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info');
        if (ext) {
          gpu = ((gl as WebGLRenderingContext).getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) || undefined;
        }
      }
    } catch {
      /* Best-effort device metadata. */
    }
    return {
      screenWidth: screen.width,
      screenHeight: screen.height,
      // 保留 2 位小数：浏览器缩放会产生 1.1000000238418579 之类的长小数，后端列为 varchar(8)
      devicePixelRatio: String(Math.round((window.devicePixelRatio ?? 1) * 100) / 100),
      ...(gpu ? { gpu } : {}),
      ...(nav.hardwareConcurrency ? { cpuCores: nav.hardwareConcurrency } : {}),
      ...(nav.deviceMemory ? { memoryGb: String(nav.deviceMemory) } : {}),
    };
  } catch {
    return undefined;
  }
}
