import { describe, expect, it } from 'vitest';
import { mergeOssUploadCorsRule } from './oss-cors-rules';

const origin = 'http://localhost:5373';

describe('合并 OSS 直传 CORS 规则', () => {
  it('为没有 CORS 的 Bucket 添加精确来源和 PUT，仅暴露 ETag', () => {
    expect(mergeOssUploadCorsRule(null, origin)).toContain(
      `<CORSRule><AllowedOrigin>${origin}</AllowedOrigin><AllowedMethod>PUT</AllowedMethod><ExposeHeader>ETag</ExposeHeader></CORSRule>`,
    );
  });

  it('保留通配规则及其他来源，给当前页面的 PUT 优先暴露 ETag', () => {
    const wildcard = {
      AllowedOrigin: 'http://localhost:*',
      AllowedMethod: ['GET', 'PUT'],
      AllowedHeader: '*',
      ExposeHeader: 'x-oss-request-id',
      MaxAgeSeconds: '0',
    };
    const unrelated = { AllowedOrigin: 'https://other.example.com', AllowedMethod: 'HEAD' };
    const xml = mergeOssUploadCorsRule({ CORSRule: [wildcard, unrelated], ResponseVary: 'false' }, origin);
    expect(xml?.match(/<AllowedOrigin>[^<]+<\/AllowedOrigin>/g)).toEqual([
      `<AllowedOrigin>${origin}</AllowedOrigin>`,
      '<AllowedOrigin>http://localhost:*</AllowedOrigin>',
      '<AllowedOrigin>https://other.example.com</AllowedOrigin>',
    ]);
    expect(xml?.match(/<ExposeHeader>[^<]+<\/ExposeHeader>/g)).toEqual([
      '<ExposeHeader>x-oss-request-id</ExposeHeader>',
      '<ExposeHeader>ETag</ExposeHeader>',
      '<ExposeHeader>x-oss-request-id</ExposeHeader>',
    ]);
    expect(xml).toContain('<MaxAgeSeconds>0</MaxAgeSeconds>');
    expect(xml).toContain('<ResponseVary>false</ResponseVary>');
  });

  it('复用单来源 PUT 规则并且重复应用时跳过写入', () => {
    const rule = { AllowedOrigin: origin, AllowedMethod: 'PUT' };
    expect(mergeOssUploadCorsRule({ CORSRule: rule }, origin)?.match(/<CORSRule>/g)).toHaveLength(1);
    expect(mergeOssUploadCorsRule({ CORSRule: { ...rule, ExposeHeader: 'etag' } }, origin)).toBeNull();
  });

  it('拒绝无法完整保存的配置和超出 OSS 限制的规则', () => {
    expect(() => mergeOssUploadCorsRule({ CORSRule: [], UnknownField: 'value' }, origin)).toThrow('无法识别');
    const rules = Array.from({ length: 20 }, (_, i) => ({
      AllowedOrigin: `https://app${i}.example.com`,
      AllowedMethod: 'GET',
    }));
    expect(() => mergeOssUploadCorsRule({ CORSRule: rules }, origin)).toThrow('20 条');
  });
});
