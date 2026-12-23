import type { z } from 'zod';
import {
  FILE_UPLOAD_CORS_REQUIREMENTS,
  type probeUploadCorsSchema,
  type ossUploadCorsResultSchema,
} from '@zenith/shared/platform';
import type { FileStorageConfigRow } from '../../db/schema';
import { httpRequest } from '../../lib/http-client';
import { createDirectPartTarget } from '../../lib/file-storage';
import { probeOssUploadCors } from './oss-upload-cors';

const unverified = {
  status: 'unverified',
  message: '暂时无法确认当前网页的直传 CORS，请检查上传 Endpoint 和网络后重试。',
} as const;

/** 复用分片地址生成逻辑，仅用占位密钥签名。预检不发送签名或任何存储密钥。 */
async function storagePreflightUrl(
  storage: Exclude<z.output<typeof probeUploadCorsSchema>['storage'], { provider: 'oss' }>,
) {
  const key = 'zenith-cors-probe';
  const target = await createDirectPartTarget(
    {
      ...storage,
      s3AccessKeyId: key,
      s3SecretAccessKey: key,
      cosSecretId: key,
      cosSecretKey: key,
      obsAccessKeyId: key,
      obsSecretAccessKey: key,
      bosAccessKeyId: key,
      bosSecretAccessKey: key,
      kodoSecretKey: key,
      azureAccountKey: Buffer.from(key).toString('base64'),
    } as FileStorageConfigRow,
    key,
    key,
    1,
    60,
  );
  const url = new URL(target.url);
  for (const name of [...url.searchParams.keys()]) {
    if (!['uploadId', 'partNumber', 'comp', 'blockid'].includes(name)) url.searchParams.delete(name);
  }
  return url;
}

function responseTokens(headers: Headers, name: string) {
  return (headers.get(name) ?? '').split(',').map((value) => value.trim().toLowerCase());
}

async function isCorsDenial(response: Response) {
  if (response.status !== 403) return false;
  if (response.headers.get('x-ms-error-code') === 'CorsPreflightFailure') return true;
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    let body = '';
    const decoder = new TextDecoder();
    while (body.length < 2048) {
      const { done, value } = await reader.read();
      if (done) break;
      body += decoder.decode(value.subarray(0, 2048 - body.length), { stream: true });
    }
    return /CORSResponse:|CORS is not enabled|This CORS request is not allowed|CorsPreflightFailure/i.test(body);
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export async function probeStorageUploadCors({
  storage,
  origin,
}: z.output<typeof probeUploadCorsSchema>): Promise<z.output<typeof ossUploadCorsResultSchema>> {
  if (storage.provider === 'oss') return probeOssUploadCors({ ...storage, origin });
  const required = FILE_UPLOAD_CORS_REQUIREMENTS[storage.provider];
  try {
    const url = await storagePreflightUrl(storage);
    if (url.username || url.password) return unverified;
    if (url.origin === origin) return { status: 'allowed', message: '当前网页与上传地址同源。' };
    const requestHeaders = required.requestHeaders.map((header) => header.toLowerCase()).sort();
    const response = await httpRequest(url.href, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        ...(requestHeaders.length ? { 'Access-Control-Request-Headers': requestHeaders.join(',') } : {}),
      },
      timeout: 5000,
      ssrfProtection: true,
      circuitBreaker: false,
      httpLog: { level: 'off' },
    });
    if (!response.ok) {
      const denied = await isCorsDenial(response.raw);
      if (!response.raw.bodyUsed) await response.raw.body?.cancel();
      return denied ? { status: 'blocked', message: '云存储的 CORS 规则拒绝当前网页的直传请求。' } : unverified;
    }
    await response.raw.body?.cancel();
    const allowOrigin = response.headers.get('Access-Control-Allow-Origin');
    const allowMethods = responseTokens(response.headers, 'Access-Control-Allow-Methods');
    const allowHeaders = responseTokens(response.headers, 'Access-Control-Allow-Headers');
    const exposed = responseTokens(response.headers, 'Access-Control-Expose-Headers');
    if (
      (allowOrigin !== origin && allowOrigin !== '*') ||
      !allowMethods.some((method) => method === '*' || method === 'put')
    ) {
      return { status: 'blocked', message: 'CORS 规则未允许当前网页执行 PUT。' };
    }
    const missing = requestHeaders.filter(
      (header) => !allowHeaders.includes(header) && (header === 'authorization' || !allowHeaders.includes('*')),
    );
    if (missing.length) return { status: 'blocked', message: `CORS 规则未允许直传请求头 ${missing.join('、')}。` };
    if (required.exposeHeaders.some((header) => !exposed.includes(header.toLowerCase()) && !exposed.includes('*'))) {
      return { status: 'blocked', message: 'CORS 规则未暴露 ETag，浏览器无法确认已上传的分片。' };
    }
    return { status: 'allowed', message: 'CORS 已允许当前网页发送直传请求。' };
  } catch {
    return unverified;
  }
}
