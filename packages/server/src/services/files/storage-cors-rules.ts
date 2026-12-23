import { HTTPException } from 'hono/http-exception';
import { FILE_UPLOAD_CORS_REQUIREMENTS, isStorageCorsOrigin, type UploadCorsTarget } from '@zenith/shared/platform';
import { matchesCorsPattern } from './oss-cors-rules';

const formats = {
  oss: ['AllowedOrigin', 'AllowedMethod', 'AllowedHeader', 'ExposeHeader', 20],
  s3: ['AllowedOrigins', 'AllowedMethods', 'AllowedHeaders', 'ExposeHeaders', 100],
  cos: ['AllowedOrigins', 'AllowedMethods', 'AllowedHeaders', 'ExposeHeaders', 100],
  obs: ['AllowedOrigin', 'AllowedMethod', 'AllowedHeader', 'ExposeHeader', 100],
  bos: ['allowedOrigins', 'allowedMethods', 'allowedHeaders', 'allowedExposeHeaders', 100],
  kodo: ['allowed_origin', 'allowed_method', 'allowed_header', 'exposed_header', 10],
  azure: ['allowedOrigins', 'allowedMethods', 'allowedHeaders', 'exposedHeaders', 5],
} as const;

export function readStorageCorsRules(provider: UploadCorsTarget['provider'], current: unknown) {
  const [originKey, methodKey, headerKey, exposeKey, ruleLimit] = formats[provider];
  const isAzure = provider === 'azure';
  const invalid = () => new HTTPException(400, { message: '无法完整读取现有 CORS 规则，请在云存储控制台检查配置。' });
  const values = (value: unknown) => {
    if (value === undefined) return [];
    if (isAzure && typeof value === 'string')
      return value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    if (Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string')) return value;
    throw invalid();
  };
  if (!Array.isArray(current)) throw invalid();
  const rules = current.map((raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
    const rule = raw as Record<string, unknown>;
    const origins = values(rule[originKey]);
    const methods = values(rule[methodKey]);
    if (!origins.length || !methods.length) throw invalid();
    return { rule, origins, methods, allowedHeaders: values(rule[headerKey]), exposedHeaders: values(rule[exposeKey]) };
  });
  return { rules, ruleLimit };
}

export function updateStorageCorsOrigins(
  provider: UploadCorsTarget['provider'],
  current: unknown,
  origins: string[][],
) {
  const [originKey, methodKey, headerKey, exposeKey] = formats[provider];
  const { rules, ruleLimit } = readStorageCorsRules(provider, current);
  if (origins.length < rules.length)
    throw new HTTPException(400, { message: '规则列表不完整，请重新读取云端 CORS 规则。' });
  const activeCount = origins.filter((values) => values.length > 0).length;
  if (activeCount < 1 || activeCount > ruleLimit) {
    throw new HTTPException(400, { message: `请保留至少一条 CORS 规则，规则总数最多 ${ruleLimit} 条。` });
  }
  const encode = (values: readonly string[]) => (provider === 'azure' ? values.join(',') : values);
  const requirements = FILE_UPLOAD_CORS_REQUIREMENTS[provider];
  return origins.flatMap((values, index) => {
    if (values.length === 0) return [];
    const existing = rules[index];
    const unique = [...new Set(values)];
    if (unique.some((value) => !existing?.origins.includes(value) && !isStorageCorsOrigin(value))) {
      throw new HTTPException(400, { message: `规则 ${index + 1} 的来源格式不正确，请填写带协议的来源域名。` });
    }
    if (existing) return [{ ...existing.rule, [originKey]: encode(unique) }];
    return [
      {
        [originKey]: encode(unique),
        [methodKey]: encode(['PUT']),
        [headerKey]: encode(requirements.requestHeaders),
        [exposeKey]: encode(requirements.exposeHeaders),
        ...(provider === 'azure' ? { maxAgeInSeconds: 60 } : {}),
      },
    ];
  });
}

export function mergeStorageCorsRules(
  provider: Exclude<UploadCorsTarget['provider'], 'oss'>,
  current: unknown,
  origin: string,
) {
  const [originKey, methodKey, headerKey, exposeKey] = formats[provider];
  const requirements = FILE_UPLOAD_CORS_REQUIREMENTS[provider];
  const isAzure = provider === 'azure';
  const { rules, ruleLimit } = readStorageCorsRules(provider, current);
  const includes = (list: string[], header: string) =>
    list.some((value) => value.toLowerCase() === header.toLowerCase());
  const allowsHeader = (list: string[], header: string) =>
    list.some(
      (value) =>
        (header !== 'Authorization' || value !== '*') && matchesCorsPattern(value.toLowerCase(), header.toLowerCase()),
    );
  const originAndMethod = rules.findIndex(
    ({ origins, methods }) =>
      origins.some((pattern) => matchesCorsPattern(pattern, origin)) &&
      methods.some((method) => method.toUpperCase() === 'PUT' || method === '*'),
  );
  const matching = rules[originAndMethod];
  if (
    matching &&
    requirements.requestHeaders.every((header) => allowsHeader(matching.allowedHeaders, header)) &&
    requirements.exposeHeaders.every((header) => includes(matching.exposedHeaders, header))
  )
    return null;

  const headers = [...(matching?.allowedHeaders ?? [])];
  const expose = [...(matching?.exposedHeaders ?? [])];
  for (const header of requirements.requestHeaders) if (!allowsHeader(headers, header)) headers.push(header);
  for (const header of requirements.exposeHeaders) if (!includes(expose, header)) expose.push(header);
  const encode = (list: string[]) => (isAzure ? list.join(',') : list);
  const exact =
    matching?.origins.length === 1 &&
    matching.origins[0] === origin &&
    matching.methods.length === 1 &&
    matching.methods[0].toUpperCase() === 'PUT';
  const next: Record<string, unknown> = {
    ...matching?.rule,
    [originKey]: encode([origin]),
    [methodKey]: encode(['PUT']),
    [headerKey]: encode(headers),
    [exposeKey]: encode(expose),
    ...(isAzure ? { maxAgeInSeconds: matching?.rule.maxAgeInSeconds ?? 60 } : {}),
  };
  if (!exact) {
    delete next.ID;
    delete next.Id;
  }
  const merged = rules.map(({ rule }) => rule);
  merged.splice(originAndMethod === -1 ? merged.length : originAndMethod, exact ? 1 : 0, next);
  if (merged.length > ruleLimit)
    throw new HTTPException(400, { message: `已达到 ${ruleLimit} 条 CORS 规则上限，请先在云存储控制台合并规则。` });
  return merged;
}
