import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestOssBucketCors } from '../../lib/file-storage';
import redis from '../../lib/redis';
import { configureOssUploadCors } from './file-storage-configs.service';

vi.mock('../../lib/file-storage', () => ({ requestOssBucketCors: vi.fn() }));
vi.mock('../../lib/redis', () => ({ default: { set: vi.fn(), eval: vi.fn() } }));

const draft = {
  target: 'draft',
  ossEndpoint: 'oss-cn-hangzhou.aliyuncs.com',
  ossBucket: 'example-bucket',
  ossRegion: 'oss-cn-hangzhou',
  ossAccessKeyId: 'test-access-key',
  ossAccessKeySecret: 'test-secret',
  origin: 'http://localhost:5373',
} as const;

describe('配置 OSS 浏览器直传 CORS', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(redis.set).mockResolvedValue('OK');
    vi.mocked(redis.eval).mockResolvedValue(1);
  });

  it('OSS 明确表示尚无规则时写入新配置，并释放 Bucket 锁', async () => {
    vi.mocked(requestOssBucketCors).mockRejectedValueOnce(Object.assign(new Error(), { code: 'NoSuchCORSConfiguration' }));
    vi.mocked(requestOssBucketCors).mockResolvedValueOnce(undefined);
    expect(await configureOssUploadCors(draft)).toEqual({ changed: true });
    expect(requestOssBucketCors).toHaveBeenNthCalledWith(2, draft, expect.stringContaining('<ExposeHeader>ETag</ExposeHeader>'));
    expect(redis.eval).toHaveBeenCalledOnce();
  });

  it('读取权限不足时结束操作并释放 Bucket 锁', async () => {
    vi.mocked(requestOssBucketCors).mockRejectedValueOnce(Object.assign(new Error(), { code: 'AccessDenied' }));
    await expect(configureOssUploadCors(draft)).rejects.toThrow('oss:GetBucketCors');
    expect(requestOssBucketCors).toHaveBeenCalledOnce();
    expect(redis.eval).toHaveBeenCalledOnce();
  });
});
