import { describe, expect, it } from 'vitest';
import { sameUploadCorsTarget } from '@zenith/shared/platform';
import { mergeStorageCorsRules, updateStorageCorsOrigins } from './storage-cors-rules';

const origin = 'https://admin.example.com';

describe('合并云存储直传 CORS 规则', () => {
  it('允许请求中的存储字段采用不同的键顺序', () => {
    expect(
      sameUploadCorsTarget(
        { provider: 'oss', ossBucket: 'example-bucket', ossEndpoint: 'oss-cn-hangzhou.aliyuncs.com' },
        { ossEndpoint: 'oss-cn-hangzhou.aliyuncs.com', ossBucket: 'example-bucket', provider: 'oss' },
      ),
    ).toBe(true);
  });
  it('Azure 域名编辑保留现有请求规则，并能新增一条直传规则', () => {
    const existing = {
      allowedOrigins: 'https://old.example.com,https://keep.example.com',
      allowedMethods: 'GET,HEAD',
      allowedHeaders: '',
      exposedHeaders: 'ETag',
      maxAgeInSeconds: 90,
    };
    expect(
      updateStorageCorsOrigins('azure', [existing], [[origin, 'https://keep.example.com'], ['http://localhost:5373']]),
    ).toEqual([
      { ...existing, allowedOrigins: `${origin},https://keep.example.com` },
      {
        allowedOrigins: 'http://localhost:5373',
        allowedMethods: 'PUT',
        allowedHeaders: 'x-ms-version',
        exposedHeaders: '',
        maxAgeInSeconds: 60,
      },
    ]);
  });

  it('新增来源拒绝路径，保留已存在的厂商来源写法', () => {
    const existing = { AllowedOrigins: ['legacy.example.com'], AllowedMethods: ['GET'] };
    expect(updateStorageCorsOrigins('s3', [existing], [['legacy.example.com', 'https://*.example.com']])).toEqual([
      { ...existing, AllowedOrigins: ['legacy.example.com', 'https://*.example.com'] },
    ]);
    expect(() => updateStorageCorsOrigins('s3', [existing], [['https://example.com/path']])).toThrow('来源格式不正确');
  });

  it('清空来源移除对应规则，保留后续规则的方法', () => {
    const first = { AllowedOrigins: ['https://old.example.com'], AllowedMethods: ['PUT'] };
    const second = { AllowedOrigins: [origin], AllowedMethods: ['GET'] };
    expect(updateStorageCorsOrigins('s3', [first, second], [[], [origin]])).toEqual([second]);
    expect(() => updateStorageCorsOrigins('s3', [first, second], [[], []])).toThrow('至少一条');
  });
  it.each([
    ['s3', 'AllowedOrigins', 'AllowedMethods', 'ExposeHeaders'],
    ['cos', 'AllowedOrigins', 'AllowedMethods', 'ExposeHeaders'],
    ['obs', 'AllowedOrigin', 'AllowedMethod', 'ExposeHeader'],
    ['bos', 'allowedOrigins', 'allowedMethods', 'allowedExposeHeaders'],
  ] as const)('%s 使用对应厂商字段，并保留现有来源及规则顺序', (provider, originKey, methodKey, exposeKey) => {
    const existing = { [originKey]: ['https://*.example.com'], [methodKey]: ['GET', 'PUT'], [exposeKey]: ['x-test'] };
    const updated = mergeStorageCorsRules(provider, [existing], origin);
    expect(updated).toEqual([
      expect.objectContaining({ [originKey]: [origin], [methodKey]: ['PUT'], [exposeKey]: ['x-test', 'ETag'] }),
      existing,
    ]);
    expect(mergeStorageCorsRules(provider, updated, origin)).toBeNull();
  });

  it('七牛显式允许 Authorization，保留已有请求头通配规则', () => {
    const existing = { allowed_origin: [origin], allowed_method: ['PUT'], allowed_header: ['*'], max_age: 30 };
    const updated = mergeStorageCorsRules('kodo', [existing], origin);
    expect(updated).toEqual([expect.objectContaining({ allowed_header: ['*', 'Authorization'], max_age: 30 })]);
    expect(mergeStorageCorsRules('kodo', updated, origin)).toBeNull();
  });

  it('Azure 使用服务级规则的逗号分隔字段，并保留其他规则', () => {
    const existing = {
      allowedOrigins: 'https://other.example.com',
      allowedMethods: 'GET,HEAD',
      allowedHeaders: '',
      exposedHeaders: '',
      maxAgeInSeconds: 90,
    };
    expect(mergeStorageCorsRules('azure', [existing], origin)).toEqual([
      existing,
      {
        allowedOrigins: origin,
        allowedMethods: 'PUT',
        allowedHeaders: 'x-ms-version',
        exposedHeaders: '',
        maxAgeInSeconds: 60,
      },
    ]);
  });

  it('拒绝未知或缺失的规则列表', () => {
    expect(() => mergeStorageCorsRules('s3', undefined, origin)).toThrow('无法完整读取');
    expect(() => mergeStorageCorsRules('s3', [{}], origin)).toThrow('无法完整读取');
  });
});
