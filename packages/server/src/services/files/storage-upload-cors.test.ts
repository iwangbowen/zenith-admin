import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadCorsTarget } from '@zenith/shared/platform';
import { httpRequest } from '../../lib/http-client';
import { probeStorageUploadCors } from './storage-upload-cors';

vi.mock('../../lib/http-client', () => ({ httpRequest: vi.fn() }));

const origin = 'http://localhost:5373';
const targets = [
  [
    {
      provider: 's3',
      s3Region: 'us-east-1',
      s3Bucket: 'test-bucket',
      s3ForcePathStyle: true,
      s3Endpoint: 'https://storage.example.com',
    },
    'storage.example.com',
    undefined,
  ],
  [
    { provider: 'cos', cosRegion: 'ap-beijing', cosBucket: 'test-bucket-1234567890' },
    'test-bucket-1234567890.cos.ap-beijing.myqcloud.com',
    undefined,
  ],
  [
    { provider: 'obs', obsEndpoint: 'https://obs.cn-north-4.myhuaweicloud.com', obsBucket: 'test-bucket' },
    'test-bucket.obs.cn-north-4.myhuaweicloud.com',
    undefined,
  ],
  [
    { provider: 'bos', bosEndpoint: 'https://bj.bcebos.com', bosBucket: 'test-bucket' },
    'test-bucket.bj.bcebos.com',
    undefined,
  ],
  [
    { provider: 'kodo', kodoBucket: 'test-bucket', kodoAccessKey: 'testkey', kodoRegion: 'Zone_z0' },
    'up.qiniup.com',
    'authorization,content-md5,content-type',
  ],
  [
    { provider: 'azure', azureAccountName: 'testaccount', azureContainerName: 'test-container' },
    'testaccount.blob.core.windows.net',
    'x-ms-version',
  ],
] as const satisfies readonly (readonly [UploadCorsTarget, string, string | undefined])[];

function mockPreflight(status: number, headers: Record<string, string>, body?: string) {
  const raw = new Response(body, { status, headers });
  vi.mocked(httpRequest).mockResolvedValue({
    status,
    ok: raw.ok,
    headers: raw.headers,
    url: raw.url,
    raw,
    text: () => raw.text(),
    json: () => raw.json(),
    arrayBuffer: () => raw.arrayBuffer(),
  });
}

describe('跨厂商直传预检', () => {
  beforeEach(() => vi.resetAllMocks());

  it.each(targets)('使用实际分片地址的主机及请求头探测 $provider', async (storage, hostname, requestedHeaders) => {
    mockPreflight(200, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'PUT',
      ...(requestedHeaders
        ? { 'Access-Control-Allow-Headers': requestedHeaders }
        : { 'Access-Control-Expose-Headers': 'ETag' }),
    });
    expect(await probeStorageUploadCors({ storage, origin })).toMatchObject({ status: 'allowed' });
    const [url, options] = vi.mocked(httpRequest).mock.calls[0];
    expect(new URL(url).hostname).toBe(hostname);
    expect(url).not.toMatch(/signature|credential|authorization|[?&]sig=/i);
    expect(new Headers(options?.headers).get('Access-Control-Request-Headers')).toBe(requestedHeaders ?? null);
    if (storage.provider === 's3') expect(new URL(url).pathname).toMatch(/^\/test-bucket\//);
  });

  it('区分厂商拒绝 CORS 与普通 403', async () => {
    mockPreflight(403, {}, '<Error><Message>CORSResponse: This CORS request is not allowed</Message></Error>');
    expect(await probeStorageUploadCors({ storage: targets[0][0], origin })).toMatchObject({ status: 'blocked' });
    mockPreflight(403, {}, 'Forbidden');
    expect(await probeStorageUploadCors({ storage: targets[0][0], origin })).toMatchObject({ status: 'unverified' });
  });
});
