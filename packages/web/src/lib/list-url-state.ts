import * as z from 'zod';
import { paginationQuery } from '@zenith/shared/core';

const dateTag = '__date';
const unsetTag = '__unset';
const dateValue = z.iso.datetime();
export const listUrlPage = paginationQuery.shape.page;
export const listUrlPageSize = paginationQuery.shape.pageSize;

export function parseListUrlValue<T>(schema: z.ZodType<T>, raw: string | null): T | undefined {
  if (raw === null || raw === '') return undefined;
  const result = schema.safeParse(raw);
  return result.success ? result.data : undefined;
}

export function encodeListFilters(filters: unknown, defaults: unknown): string {
  const values = { ...(filters as object) } as Record<string, unknown>;
  for (const [key, fallback] of Object.entries(defaults as object)) {
    if (fallback !== undefined && values[key] === undefined) values[key] = { [unsetTag]: true };
  }
  return JSON.stringify(values, function (this: Record<string, unknown>, key, value: unknown) {
    const input = this[key];
    return input instanceof Date && Number.isFinite(input.valueOf()) ? { [dateTag]: input.toISOString() } : value;
  });
}

export const listFilterDate = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) return value;
  const iso = dateValue.safeParse((value as Record<string, unknown>)[dateTag]);
  return iso.success ? new Date(iso.data) : value;
}, z.date());

function decodeFilterValue(value: unknown, example: unknown): unknown {
  if (value === null) return example == null ? example : undefined;
  if (Array.isArray(value) && (Array.isArray(example) || example == null)) {
    const items = value.map((item, index) =>
      decodeFilterValue(item, Array.isArray(example) ? example[index] : undefined),
    );
    return items.every((item) => item !== undefined) ? items : undefined;
  }
  if (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length === 1 &&
    (example == null || example instanceof Date)
  ) {
    const parsed = listFilterDate.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }
  if (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return example == null || typeof value === typeof example ? value : undefined;
  }
  return undefined;
}

export function decodeListFilters<T>(
  raw: string,
  defaults: T,
  fields: z.ZodRawShape | undefined,
  fixed: readonly string[],
): T | undefined {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const excluded = new Set(fields ? ['page', 'pageSize', 'sortBy', 'sortOrder', ...fixed] : fixed);
  const entries = Object.entries(input).flatMap(([key, value]) => {
    if (excluded.has(key)) return [];
    const declared = fields ? Object.hasOwn(fields, key) : !!defaults && Object.hasOwn(defaults as object, key);
    if (!declared) return [];
    if (
      value &&
      typeof value === 'object' &&
      Object.keys(value).length === 1 &&
      (value as Record<string, unknown>)[unsetTag] === true
    )
      return [[key, undefined]];
    if (fields) {
      if (value === null) return [[key, undefined]];
      const field = fields[key] as z.ZodType;
      const parsed = field.safeParse(typeof value === 'boolean' ? String(value) : value);
      if (!parsed.success && typeof value === 'boolean') {
        const typed = field.safeParse(value);
        return typed.success ? [[key, typed.data]] : [];
      }
      return parsed.success ? [[key, parsed.data]] : [];
    }
    const parsed = decodeFilterValue(value, (defaults as Record<string, unknown>)[key]);
    return parsed === undefined ? [] : [[key, parsed]];
  });
  return { ...(defaults as object), ...Object.fromEntries(entries) } as T;
}
