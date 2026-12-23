import { isIP } from 'node:net';
import type { z } from 'zod';
import type { ossUploadCorsResultSchema, probeOssUploadCorsSchema } from '@zenith/shared/platform';
import { config } from '../../config';
import { httpRequest } from '../../lib/http-client';

const unverified = {
  status: 'unverified',
  message: '暂时无法从 OSS 确认当前网页的直传 CORS，请检查 Endpoint 和网络后重试。',
} as const;

export async function probeOssUploadCors({
  ossEndpoint,
  ossBucket,
  origin,
}: z.output<typeof probeOssUploadCorsSchema>): Promise<z.output<typeof ossUploadCorsResultSchema>> {
  try {
    const endpoint = new URL(ossEndpoint.includes('://') ? ossEndpoint : `https://${ossEndpoint}`);
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) return unverified;

    // 开发机的代理可能把公网域名映射到 Fake-IP。仅对官方 OSS HTTPS 域名允许该地址段。
    const usesOfficialHttpsEndpoint =
      endpoint.protocol === 'https:' && !endpoint.port && /^oss-[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint.hostname);

    // 与 ali-oss 的分片签名地址一致。OSS CORS 在 Bucket 级别生效，探测只需一个占位对象路径。
    if (!isIP(endpoint.hostname.replace(/^\[|\]$/g, ''))) endpoint.hostname = `${ossBucket}.${endpoint.hostname}`;
    if (endpoint.origin === origin) return { status: 'allowed', message: '当前网页与 OSS 同源，可直接发起上传请求。' };
    endpoint.pathname = '/.zenith-cors-probe';
    endpoint.search = '';
    endpoint.hash = '';

    const response = await httpRequest(endpoint.href, {
      method: 'OPTIONS',
      // 直传的 OSS 分片使用无 MIME 类型的 Blob，未设置额外请求头。
      headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' },
      timeout: 5000,
      ssrfProtection: true,
      ssrfAllowlist: config.isDevelopment && usesOfficialHttpsEndpoint ? ['198.18.0.0/15'] : undefined,
      circuitBreaker: false,
      httpLog: { level: 'off' },
    });
    await response.raw.body?.cancel();
    const errorCode = response.headers.get('x-oss-ec');
    if (response.status === 403 && errorCode === '0003-00000601') {
      return { status: 'blocked', message: 'OSS Bucket 未启用 CORS。' };
    }
    if (response.status === 403 && errorCode === '0003-00000602') {
      return { status: 'blocked', message: 'OSS Bucket 的 CORS 规则未允许当前网页执行 PUT。' };
    }
    if (!response.ok) return unverified;

    const allowedOrigin = response.headers.get('Access-Control-Allow-Origin');
    const allowedMethods = response.headers
      .get('Access-Control-Allow-Methods')
      ?.split(',')
      .map((method) => method.trim());
    if (
      (allowedOrigin !== origin && allowedOrigin !== '*') ||
      !allowedMethods?.some((method) => method === 'PUT' || method === '*')
    ) {
      return { status: 'blocked', message: 'OSS Bucket 的 CORS 规则未允许当前网页执行 PUT。' };
    }
    const exposedHeaders = response.headers
      .get('Access-Control-Expose-Headers')
      ?.toLowerCase()
      .split(',')
      .map((header) => header.trim());
    if (!exposedHeaders?.includes('etag')) {
      return { status: 'blocked', message: 'OSS Bucket 的 CORS 规则未暴露 ETag，浏览器无法确认已上传的分片。' };
    }
    return { status: 'allowed', message: 'CORS 已允许当前网页执行 PUT 并读取 ETag。' };
  } catch {
    return unverified;
  }
}
