import * as z from 'zod';
import { HTTPException } from 'hono/http-exception';

const xmlList = z.union([z.string(), z.array(z.string())]).transform((value) => [value].flat());
const ossCorsRule = z.strictObject({
  AllowedOrigin: xmlList,
  AllowedMethod: xmlList,
  AllowedHeader: xmlList.optional(),
  ExposeHeader: xmlList.optional(),
  MaxAgeSeconds: z.string().regex(/^\d+$/).optional(),
});
const ossCorsConfiguration = z.strictObject({
  CORSRule: z.union([ossCorsRule, z.array(ossCorsRule)]).transform((value) => [value].flat()),
  ResponseVary: z.enum(['true', 'false']).optional(),
});

export function matchesCorsPattern(pattern: string, origin: string) {
  const wildcard = pattern.indexOf('*');
  if (wildcard === -1) return pattern === origin;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  return origin.length >= prefix.length + suffix.length && origin.startsWith(prefix) && origin.endsWith(suffix);
}

function xmlField(name: string, value: string) {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<${name}>${escaped}</${name}>`;
}

/** 返回合并后的完整配置。null 表示已有可用规则。 */
export function mergeOssUploadCorsRule(current: unknown, origin: string): string | null {
  const config = readOssCorsConfiguration(current);
  const rules = [...config.CORSRule];
  const matchIndex = rules.findIndex(
    (rule) =>
      rule.AllowedMethod.includes('PUT') && rule.AllowedOrigin.some((pattern) => matchesCorsPattern(pattern, origin)),
  );
  const matched = rules[matchIndex];
  if (matched?.ExposeHeader?.some((header) => header.toLowerCase() === 'etag')) return null;

  const updatedRule = {
    ...matched,
    AllowedOrigin: [origin],
    AllowedMethod: ['PUT'],
    ExposeHeader: [...(matched?.ExposeHeader ?? []), 'ETag'],
  };
  // OSS 取首条匹配规则。较宽的规则前插入精确匹配，保留其允许头、暴露头及缓存设置。
  if (!matched) rules.push(updatedRule);
  else if (
    matched.AllowedOrigin.length === 1 &&
    matched.AllowedOrigin[0] === origin &&
    matched.AllowedMethod.length === 1
  ) {
    rules[matchIndex] = updatedRule;
  } else rules.splice(matchIndex, 0, updatedRule);

  return writeOssCorsConfiguration({ ...config, CORSRule: rules });
}

export function readOssCorsConfiguration(current: unknown) {
  const parsed = ossCorsConfiguration.safeParse(current === null ? { CORSRule: [], ResponseVary: 'true' } : current);
  if (!parsed.success)
    throw new HTTPException(400, { message: '无法识别现有 OSS CORS 配置，请在 OSS 控制台检查规则。' });
  return parsed.data;
}

export function writeOssCorsConfiguration(config: { CORSRule: Record<string, unknown>[]; ResponseVary?: string }) {
  const rules = config.CORSRule;
  if (rules.length > 20)
    throw new HTTPException(400, { message: 'OSS Bucket 已达到 20 条 CORS 规则上限，请先在 OSS 控制台合并规则。' });
  const xml = rules
    .map(
      (rule) =>
        `<CORSRule>${Object.entries(rule)
          .flatMap(([name, value]) =>
            value === undefined ? [] : [value].flat().map((entry) => xmlField(name, String(entry))),
          )
          .join('')}</CORSRule>`,
    )
    .join('');
  const vary = config.ResponseVary === undefined ? '' : xmlField('ResponseVary', config.ResponseVary);
  const document = `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration>${xml}${vary}</CORSConfiguration>`;
  if (Buffer.byteLength(document) > 16 * 1024)
    throw new HTTPException(400, { message: '合并后超过 OSS CORS 配置的 16 KB 上限，请先在 OSS 控制台精简规则。' });
  return document;
}
