import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestOssBucketCors } from '../../lib/file-storage';
import redis from '../../lib/redis';
import { configureOssUploadCors, readUploadCorsRules, saveUploadCorsOrigins } from './file-storage-configs.service';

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
    vi.mocked(requestOssBucketCors).mockRejectedValueOnce(
      Object.assign(new Error(), { code: 'NoSuchCORSConfiguration' }),
    );
    vi.mocked(requestOssBucketCors).mockResolvedValueOnce(undefined);
    expect(await configureOssUploadCors(draft)).toEqual({ changed: true });
    expect(requestOssBucketCors).toHaveBeenNthCalledWith(
      2,
      draft,
      expect.stringContaining('<ExposeHeader>ETag</ExposeHeader>'),
    );
    expect(redis.eval).toHaveBeenCalledOnce();
  });

  it('读取权限不足时结束操作并释放 Bucket 锁', async () => {
    vi.mocked(requestOssBucketCors).mockRejectedValueOnce(Object.assign(new Error(), { code: 'AccessDenied' }));
    await expect(configureOssUploadCors(draft)).rejects.toThrow('oss:GetBucketCors');
    expect(requestOssBucketCors).toHaveBeenCalledOnce();
    expect(redis.eval).toHaveBeenCalledOnce();
  });

  const destination = {
    target: 'draft',
    origin: draft.origin,
    config: {
      ...draft,
      provider: 'oss',
      name: '测试 OSS',
      status: 'enabled',
      isDefault: false,
      objectAcl: 'default',
      accessStrategy: 'proxy',
      uploadMode: 'browser-direct',
      presignedExpirySeconds: 1800,
    },
  } as const;
  const existing = {
    ResponseVary: 'false',
    CORSRule: {
      AllowedOrigin: 'https://old.example.com',
      AllowedMethod: ['GET', 'PUT'],
      ExposeHeader: 'ETag',
      MaxAgeSeconds: '300',
    },
  };

  it('按版本修改来源时保留同一规则的其他属性和规则顺序', async () => {
    vi.mocked(requestOssBucketCors).mockResolvedValue(existing);
    const snapshot = await readUploadCorsRules(destination);
    expect(snapshot.rules).toEqual([
      { origins: ['https://old.example.com'], methods: ['GET', 'PUT'], allowedHeaders: [], exposedHeaders: ['ETag'] },
    ]);
    const result = await saveUploadCorsOrigins({
      destination,
      revision: snapshot.revision,
      origins: [['https://new.example.com']],
    });
    expect(result).toMatchObject({
      changed: true,
      before: [['https://old.example.com']],
      after: [['https://new.example.com']],
    });
    const xml = vi.mocked(requestOssBucketCors).mock.calls[2][1];
    for (const field of [
      '<AllowedOrigin>https://new.example.com</AllowedOrigin>',
      '<AllowedMethod>GET</AllowedMethod>',
      '<ExposeHeader>ETag</ExposeHeader>',
      '<MaxAgeSeconds>300</MaxAgeSeconds>',
      '<ResponseVary>false</ResponseVary>',
    ]) {
      expect(xml).toContain(field);
    }
  });

  it('云端规则在读取后更新时拒绝旧版本写入', async () => {
    vi.mocked(requestOssBucketCors)
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ ...existing, ResponseVary: 'true' });
    const snapshot = await readUploadCorsRules(destination);
    await expect(
      saveUploadCorsOrigins({ destination, revision: snapshot.revision, origins: [['https://new.example.com']] }),
    ).rejects.toMatchObject({ status: 409 });
    expect(requestOssBucketCors).toHaveBeenCalledTimes(2);
    expect(redis.eval).toHaveBeenCalledOnce();
  });
});
