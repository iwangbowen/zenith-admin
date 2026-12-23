import { beforeEach, describe, expect, it, vi } from 'vitest';
import { httpRequest } from '../../lib/http-client';
import { probeOssUploadCors } from './oss-upload-cors';

vi.mock('../../lib/http-client', () => ({ httpRequest: vi.fn() }));

const input = {
  ossEndpoint: 'oss-cn-hangzhou.aliyuncs.com',
  ossBucket: 'example-bucket',
  origin: 'http://localhost:5373',
};

const allowedHeaders = {
  'Access-Control-Allow-Origin': input.origin,
  'Access-Control-Allow-Methods': 'GET, PUT',
};

function mockResponse(status: number, headers: Record<string, string> = {}) {
  const raw = new Response(null, { status, headers });
  vi.mocked(httpRequest).mockResolvedValue({
    status: raw.status,
    ok: raw.ok,
    url: raw.url,
    headers: raw.headers,
    raw,
    text: () => raw.text(),
    json: () => raw.json(),
    arrayBuffer: () => raw.arrayBuffer(),
  });
}

describe('OSS 浏览器直传 CORS 探测', () => {
  beforeEach(() => vi.resetAllMocks());

  it('使用分片上传地址的 Bucket 主机，以只读预检检查 PUT 和 ETag', async () => {
    mockResponse(200, { ...allowedHeaders, 'Access-Control-Expose-Headers': 'x-oss-request-id, ETag' });
    expect(await probeOssUploadCors(input)).toMatchObject({ status: 'allowed' });
    expect(httpRequest).toHaveBeenCalledWith(
      'https://example-bucket.oss-cn-hangzhou.aliyuncs.com/.zenith-cors-probe',
      expect.objectContaining({
        method: 'OPTIONS',
        headers: { Origin: input.origin, 'Access-Control-Request-Method': 'PUT' },
        ssrfProtection: true,
      }),
    );
  });

  it('预检通过但浏览器读不到 ETag 时判定为阻断', async () => {
    mockResponse(200, allowedHeaders);
    expect(await probeOssUploadCors(input)).toMatchObject({
      status: 'blocked',
      message: expect.stringContaining('ETag'),
    });
  });

  it.each(['0003-00000601', '0003-00000602'])('识别 OSS 的 CORS 拒绝码 %s', async (code) => {
    mockResponse(403, { 'x-oss-ec': code });
    expect(await probeOssUploadCors(input)).toMatchObject({ status: 'blocked' });
  });

  it('普通 403 和连接失败均为无法确认', async () => {
    mockResponse(403);
    expect(await probeOssUploadCors(input)).toMatchObject({ status: 'unverified' });
    vi.mocked(httpRequest).mockRejectedValueOnce(new Error('timeout'));
    expect(await probeOssUploadCors(input)).toMatchObject({ status: 'unverified' });
  });
});
