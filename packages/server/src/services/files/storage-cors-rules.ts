import { HTTPException } from 'hono/http-exception';
import { FILE_UPLOAD_CORS_REQUIREMENTS, type UploadCorsTarget } from '@zenith/shared/platform';
import { matchesCorsPattern } from './oss-cors-rules';

const formats = {
  s3: ['AllowedOrigins', 'AllowedMethods', 'AllowedHeaders', 'ExposeHeaders', 100],
  cos: ['AllowedOrigins', 'AllowedMethods', 'AllowedHeaders', 'ExposeHeaders', 100],
  obs: ['AllowedOrigin', 'AllowedMethod', 'AllowedHeader', 'ExposeHeader', 100],
  bos: ['allowedOrigins', 'allowedMethods', 'allowedHeaders', 'allowedExposeHeaders', 100],
  kodo: ['allowed_origin', 'allowed_method', 'allowed_header', 'exposed_header', 10],
  azure: ['allowedOrigins', 'allowedMethods', 'allowedHeaders', 'exposedHeaders', 5],
} as const;

export function mergeStorageCorsRules(provider: Exclude<UploadCorsTarget['provider'], 'oss'>, current: unknown, origin: string) {
  const [originKey, methodKey, headerKey, exposeKey, limit] = formats[provider];
  const requirements = FILE_UPLOAD_CORS_REQUIREMENTS[provider];
  const isAzure = provider === 'azure';
  const invalid = () => new HTTPException(400, { message: '无法完整读取现有 CORS 规则，请在云存储控制台检查配置。' });
  const values = (value: unknown) => {
    if (value === undefined) return [];
    if (isAzure && typeof value === 'string') return value.split(',').map((entry) => entry.trim()).filter(Boolean);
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
    return { rule, origins, methods, headers: values(rule[headerKey]), expose: values(rule[exposeKey]) };
  });
  const includes = (list: string[], header: string) => list.some((value) => value.toLowerCase() === header.toLowerCase());
  const allowsHeader = (list: string[], header: string) => list.some((value) => (
    (header !== 'Authorization' || value !== '*') && matchesCorsPattern(value.toLowerCase(), header.toLowerCase())
  ));
  const originAndMethod = rules.findIndex(({ origins, methods }) => origins.some((pattern) => matchesCorsPattern(pattern, origin))
    && methods.some((method) => method.toUpperCase() === 'PUT' || method === '*'));
  const matching = rules[originAndMethod];
  if (matching && requirements.requestHeaders.every((header) => allowsHeader(matching.headers, header))
    && requirements.exposeHeaders.every((header) => includes(matching.expose, header))) return null;

  const headers = [...(matching?.headers ?? [])];
  const expose = [...(matching?.expose ?? [])];
  for (const header of requirements.requestHeaders) if (!allowsHeader(headers, header)) headers.push(header);
  for (const header of requirements.exposeHeaders) if (!includes(expose, header)) expose.push(header);
  const encode = (list: string[]) => isAzure ? list.join(',') : list;
  const exact = matching?.origins.length === 1 && matching.origins[0] === origin
    && matching.methods.length === 1 && matching.methods[0].toUpperCase() === 'PUT';
  const next: Record<string, unknown> = {
    ...matching?.rule,
    [originKey]: encode([origin]), [methodKey]: encode(['PUT']),
    [headerKey]: encode(headers), [exposeKey]: encode(expose),
    ...(isAzure ? { maxAgeInSeconds: matching?.rule.maxAgeInSeconds ?? 60 } : {}),
  };
  if (!exact) {
    delete next.ID;
    delete next.Id;
  }
  const merged = rules.map(({ rule }) => rule);
  merged.splice(originAndMethod === -1 ? merged.length : originAndMethod, exact ? 1 : 0, next);
  if (merged.length > limit) throw new HTTPException(400, { message: `已达到 ${limit} 条 CORS 规则上限，请先在云存储控制台合并规则。` });
  return merged;
}
