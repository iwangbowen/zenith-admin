import { TOKEN_KEY, REFRESH_TOKEN_KEY } from '@zenith/shared/core';
import { authContract } from '@zenith/shared/identity';
import { config } from '@/config';
import { HttpClient, type ApiResponseWithMeta, type HttpRequestOptions } from './http-client';
import { downloadBlob } from './download';
import { showRequestErrorToast } from './request-toast';

export type { ApiResponseWithMeta } from './http-client';

export type RequestOptions = HttpRequestOptions;
export const ADMIN_AUTH_INVALIDATED_EVENT = 'auth:invalidated';

function uploadWithProgress(
  url: string,
  options: RequestInit,
  body: FormData,
  onProgress: (percent: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    new Headers(options.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    xhr.addEventListener('load', () => {
      if (xhr.status < 200) {
        reject(new TypeError('Upload did not return an HTTP response'));
        return;
      }
      const headers = new Headers();
      for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
        const separator = line.indexOf(':');
        if (separator > 0) headers.append(line.slice(0, separator), line.slice(separator + 1).trim());
      }
      const responseBody = [204, 205, 304].includes(xhr.status) ? null : xhr.responseText;
      resolve(new Response(responseBody, { status: xhr.status, headers }));
    });
    xhr.addEventListener('error', () => reject(new TypeError('Upload network error')));
    xhr.addEventListener('abort', () => reject(signal?.reason ?? new DOMException('Upload aborted', 'AbortError')));
    if (signal) {
      const onAbort = () => xhr.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      xhr.addEventListener('loadend', () => signal.removeEventListener('abort', onAbort));
    }
    xhr.send(body);
  });
}

/**
 * 后台 admin 端 HTTP 客户端。
 * 通用逻辑（token 注入 / 401 刷新重试 / 429 / 错误提示）见 http-client.ts，
 * 本类额外提供带上传进度的 postForm 与二进制下载 download。
 */
class Request extends HttpClient {
  async postForm<T>(
    url: string,
    body: FormData,
    opts: RequestOptions & { onProgress?: (percent: number) => void } = {},
  ): Promise<ApiResponseWithMeta<T>> {
    const { onProgress, ...restOpts } = opts;
    if (!onProgress) return this.request<T>(url, { method: 'POST', body, ...restOpts });
    try {
      return await this.requestWithTransport<T>(url, { method: 'POST', body, ...restOpts }, (url, options) =>
        uploadWithProgress(url, options, body, onProgress),
      );
    } catch (error) {
      if (!restOpts.signal?.aborted) throw error;
      return { code: -1, message: '已取消', data: null as unknown as T };
    }
  }

  /**
   * 拉取二进制响应（默认 GET，可传 method / body 走 POST 导出等）：复用 fetchRaw 的鉴权与 401 刷新重试，
   * 非 2xx 按统一错误提示处理。返回 null 表示失败已被处理（含跳转登录），调用方无需再提示。
   */
  async getBlob(url: string, options: RequestInit = {}): Promise<Blob | null> {
    const res = await this.fetchRaw(url, options);
    if (!res) return null;
    if (!res.ok) {
      try {
        const data = (await res.json()) as { message?: string };
        showRequestErrorToast(data?.message || '请求失败');
      } catch {
        showRequestErrorToast('请求失败');
      }
      return null;
    }
    return res.blob();
  }

  /** Download a file (binary response) - used for Excel export */
  async download(url: string, filename: string): Promise<void> {
    const blob = await this.getBlob(url);
    if (!blob) throw new Error('下载失败，请重试或在导出中心重新获取文件');
    downloadBlob(blob, filename);
  }
}

export const request = new Request({
  baseUrl: config.apiBaseUrl,
  tokenKey: TOKEN_KEY,
  refreshTokenKey: REFRESH_TOKEN_KEY,
  refreshPath: authContract.refresh.fullPath,
  loginUrl: () => `${import.meta.env.BASE_URL.replace(/\/$/, '') || ''}/login`,
  onUnauthorized: () => globalThis.dispatchEvent(new Event(ADMIN_AUTH_INVALIDATED_EVENT)),
  unauthorizedFallbackMessage: '密码错误',
  handleMaintenance: true,
  // 同一份后台产物既跑浏览器也被 Electron 承载：按预加载桥接判定终端类型，供会话展示与按终端并发限制
  clientKind: () => (globalThis.window?.electronAPI?.isElectron ? 'desktop' : 'web'),
});

/** 匿名公开客户端：不携带任何管理员 / 会员凭证，用于公开命令状态恢复。 */
export const publicRequest = new Request({
  baseUrl: config.apiBaseUrl,
  tokenKey: '__zenith_public_token__',
  refreshTokenKey: '__zenith_public_refresh_token__',
  refreshPath: authContract.refresh.fullPath,
  loginUrl: () => `${import.meta.env.BASE_URL.replace(/\/$/, '') || ''}/login`,
  unauthorizedFallbackMessage: '未授权',
  handleMaintenance: false,
});
