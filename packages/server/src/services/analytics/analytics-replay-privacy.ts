import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { HTTPException } from 'hono/http-exception';
import { isPlainObject } from '@zenith/shared/core';
import { redactAnalyticsText, stripAnalyticsUrl } from '@zenith/shared/analytics';

export const REPLAY_SEGMENT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_DECODED_BYTES = 8 * 1024 * 1024;
const unzip = promisify(gunzip);
const zip = promisify(gzip);

function mask(value: string) {
  return value.replace(/\S/g, '*');
}

export async function scrubReplaySegment(data: Buffer, maskAllText: boolean): Promise<Buffer> {
  let events: unknown;
  try {
    const decoded =
      data[0] === 0x1f && data[1] === 0x8b ? await unzip(data, { maxOutputLength: MAX_DECODED_BYTES }) : data;
    events = JSON.parse(decoded.toString('utf8'));
  } catch {
    throw new HTTPException(400, { message: '无法读取回放分片' });
  }
  if (
    !Array.isArray(events) ||
    events.some((event) => !isPlainObject(event) || !Number.isFinite(event.timestamp) || !Number.isInteger(event.type))
  ) {
    throw new HTTPException(400, { message: '回放分片格式非法' });
  }
  const objects: unknown[] = [...events];
  while (objects.length) {
    const value = objects.pop();
    if (Array.isArray(value)) {
      for (const item of value) objects.push(item);
      continue;
    }
    if (!isPlainObject(value)) continue;
    for (const [key, item] of Object.entries(value)) {
      if (typeof item !== 'string') {
        if (item && typeof item === 'object') objects.push(item);
      } else if (
        key === 'value' ||
        (key === 'text' && value.source === 5) ||
        (maskAllText && ['text', 'textContent', 'label', 'title', 'placeholder', 'alt', 'aria-label'].includes(key))
      ) {
        value[key] = mask(item);
      } else if (['href', 'url', 'src', 'pageUrl'].includes(key)) {
        value[key] = stripAnalyticsUrl(item);
      } else if (key === 'text' || key === 'textContent' || key === 'label' || key === 'title') {
        value[key] = redactAnalyticsText(item);
      } else if (/(?:password|token|authorization|cookie|secret)/i.test(key)) {
        delete value[key];
      }
    }
  }
  const result = await zip(Buffer.from(JSON.stringify(events)));
  if (result.length > REPLAY_SEGMENT_MAX_BYTES) throw new HTTPException(400, { message: '分片超出大小上限' });
  return result;
}
