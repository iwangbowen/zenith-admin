import { maskBankCard, maskEmail, maskIdCard, maskPhone } from './masking';

const SENSITIVE_KEYS = [
  'password',
  'secret',
  'token',
  'authorization',
  'cookie',
  'webhook',
  'accessKey',
  'access_key',
  'privateKey',
  'private_key',
  'apiKey',
  'api_key',
  'clientSecret',
  'refreshToken',
  'indexNowKey',
  'x-api-key',
  'apiv3',
  'credential',
  'aeskey',
].map((key) => key.toLowerCase());

type PiiMaskType = 'phone' | 'email' | 'id_card' | 'bank_card';

/** Cookie / URL 查询串中额外需要整体遮蔽的短凭证键，避免只看后缀 token/secret 漏掉 code、sign 等。 */
const SENSITIVE_QUERY_KEYS = new Set([
  'code',
  'otp',
  'pin',
  'key',
  'sign',
  'signature',
  'session',
  'sessionid',
  'ticket',
  'assertion',
  'samlresponse',
  'samlrequest',
  'access_token',
  'refresh_token',
  'id_token',
]);

function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase();
}

/** 识别 PII 字段名，返回其对应的脱敏类型；普通业务字段（如 name、keyword）不在这里做全局遮蔽。 */
export function piiMaskTypeForKey(key: string): PiiMaskType | null {
  const normalized = normalizeKey(key);
  if (/(?:^|_)telephone(?:_|$)/.test(normalized) || normalized.includes('phone')) return 'phone';
  if (/(?:^|_)mobile(?:_|$)/.test(normalized)) return 'phone';
  if (/(?:^|_)email(?:_|$)/.test(normalized)) return 'email';
  if (/(?:^|_)(?:id|identity)_?(?:card|number|no)(?:_|$)/.test(normalized)) return 'id_card';
  if (/(?:^|_)certificate_?(?:no|number)(?:_|$)/.test(normalized)) return 'id_card';
  if (/(?:^|_)bank_?(?:card|account)(?:_|$)/.test(normalized) || /(?:^|_)card_?(?:no|number)(?:_|$)/.test(normalized)) {
    return 'bank_card';
  }
  return null;
}

function isSecretKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEYS.some((sensitive) => lower.includes(sensitive));
}

/** 字段名是否包含敏感片段（密钥或 PII），与 redactBody 使用同一口径。 */
export function isSensitiveKey(key: string): boolean {
  return isSecretKey(key) || piiMaskTypeForKey(key) !== null;
}

function maskPiiValue(value: unknown, type: PiiMaskType): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return '***';
  const text = String(value);
  if (text === '') return text;
  switch (type) {
    case 'phone':
      return maskPhone(text);
    case 'email':
      return maskEmail(text);
    case 'id_card':
      return maskIdCard(text);
    case 'bank_card':
      return maskBankCard(text);
  }
}

const EMAIL_IN_TEXT_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ID_CARD_IN_TEXT_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g;
const BANK_CARD_IN_TEXT_RE = /(?<!\d)\d{16,19}(?!\d)/g;
const PHONE_IN_TEXT_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d{4}){2}(?!\d)/g;

/** 文本中的手机号、邮箱、证件号、银行卡号统一脱敏，保留可读的掩码格式。 */
export function redactText(text: string): string {
  if (!text) return text;
  return text
    .replace(EMAIL_IN_TEXT_RE, (match) => maskEmail(match))
    .replace(ID_CARD_IN_TEXT_RE, (match) => maskIdCard(match))
    .replace(BANK_CARD_IN_TEXT_RE, (match) => maskBankCard(match))
    .replace(PHONE_IN_TEXT_RE, (match) => maskPhone(match.replace(/[- ]/g, '')));
}

function decodeQueryPart(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

function isSensitiveQueryKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_QUERY_KEYS.has(lower) || isSensitiveKey(key);
}

/** 对 URL 查询串中的凭证键整体遮蔽，并对普通参数值里的 PII 做文本脱敏。 */
export function redactQueryString(query: string): string {
  if (!query) return query;
  return query
    .split('&')
    .map((pair) => {
      if (!pair) return pair;
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const rawKey = pair.slice(0, eq);
      const rawValue = pair.slice(eq + 1);
      const decodedKey = decodeQueryPart(rawKey);
      if (isSensitiveQueryKey(decodedKey)) return `${rawKey}=***`;
      const decodedValue = decodeQueryPart(rawValue);
      const redacted = redactText(decodedValue);
      if (redacted === decodedValue) return pair;
      return `${rawKey}=${encodeURIComponent(redacted)}`;
    })
    .join('&');
}

/** 脱敏日志 URL：保留路径、普通查询参数和 hash，隐藏敏感参数值与 URL 中的用户口令。 */
export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  const hashIndex = rawUrl.indexOf('#');
  const hash = hashIndex >= 0 ? rawUrl.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  const withRedactedUserInfo = beforeHash.replace(
    /^([a-z][a-z0-9+.-]*:\/\/)([^/@]+)@/i,
    (match, scheme: string, userInfo: string) => {
      if (!userInfo.includes(':')) return match;
      const user = userInfo.slice(0, userInfo.indexOf(':'));
      return `${scheme}${user}:***@`;
    },
  );
  const queryIndex = withRedactedUserInfo.indexOf('?');
  if (queryIndex === -1) return `${withRedactedUserInfo}${hash}`;
  const base = withRedactedUserInfo.slice(0, queryIndex);
  const query = withRedactedUserInfo.slice(queryIndex + 1);
  return `${base}?${redactQueryString(query)}${hash}`;
}

function redactError(error: Error, seen: WeakSet<object>): void {
  try {
    const originalMessage = error.message;
    const redactedMessage = redactText(originalMessage);
    if (redactedMessage !== originalMessage) {
      if (typeof error.stack === 'string') {
        error.stack = error.stack.split(originalMessage).join(redactedMessage);
      }
      error.message = redactedMessage;
    }
    if (typeof error.stack === 'string') error.stack = redactText(error.stack);
    if ('cause' in error) {
      const cause = (error as Error & { cause?: unknown }).cause;
      if (cause && typeof cause === 'object' && !seen.has(cause)) {
        (error as Error & { cause?: unknown }).cause = redactNode(cause, seen);
      }
    }
  } catch {
    /* 只读或异常 Error 属性无法改写时保持原对象，不阻塞日志写入 */
  }
}

function redactNode(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);

  if (value instanceof Error) {
    redactError(value, seen);
  } else if (value instanceof Map) {
    for (const [key, child] of value.entries()) value.set(key, redactNode(child, seen));
    return value;
  } else if (value instanceof Set) {
    const entries = [...value];
    value.clear();
    for (const entry of entries) value.add(redactNode(entry, seen));
    return value;
  } else if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      value[index] = redactNode(value[index], seen);
    }
    return value;
  }

  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const child = record[key];
    const piiType = piiMaskTypeForKey(key);
    if (piiType) {
      record[key] = maskPiiValue(child, piiType);
    } else if (isSecretKey(key)) {
      record[key] = '***';
    } else {
      record[key] = redactNode(child, seen);
    }
  }
  return value;
}

/**
 * 克隆并脱敏任意可序列化日志载荷：敏感字段名替换为 '***'，PII 字段按类型打码，
 * 普通字符串里的手机号 / 邮箱 / 证件号 / 银行卡号也会被识别并打码。不修改原始对象。
 */
export function redactBody(body: unknown): unknown {
  if (body === null || body === undefined) return body;
  if (typeof body === 'string') return redactText(body);
  if (typeof body !== 'object') return body;
  try {
    const clone = structuredClone(body);
    return redactNode(clone, new WeakSet());
  } catch {
    return '[unserializable]';
  }
}

export function sanitizeBody(body: unknown): string {
  if (body === null || body === undefined) return '';
  try {
    return JSON.stringify(redactBody(body)) ?? '';
  } catch {
    return typeof body === 'string' ? redactText(body).slice(0, 512) : '[unserializable]';
  }
}

// ─── 日志字段写入降级 ──────────────────────────────────────────────────────────
// 日志表 varchar / smallint 中的值可能来自请求头、UA 等不受控输入，
// 写入前统一做长度截断 / 越界转换 null，防止 PG 字符数错误导致日志丢失或阻塞主流程。

const SMALLINT_MAX = 32767;

/** 截断到 varchar 列长度，空串 / 纯空白返回 null */
export function truncateVarchar(value: string | null | undefined, maxLength: number): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

/** 转换为 smallint 合法值或布尔 / null，越界返回 null */
export function clampSmallint(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const int = Math.trunc(value);
  return int >= 0 && int <= SMALLINT_MAX ? int : null;
}
