import * as z from 'zod';
import { paginationQuery } from '@zenith/shared/core';

const dateTag = '__date';
const dateValue = z.iso.datetime();
export const listUrlPage = paginationQuery.shape.page;
export const listUrlPageSize = paginationQuery.shape.pageSize;

export function parseListUrlValue<T>(schema: z.ZodType<T>, raw: string | null): T | undefined {
  if (raw === null || raw === '') return undefined;
  const result = schema.safeParse(raw);
  return result.success ? result.data : undefined;
}

export function encodeListFilters(filters: unknown, defaults: unknown): string {
  const values = { ...(defaults as object), ...(filters as object) } as Record<string, unknown>;
  for (const key of Object.keys(defaults as object)) if (values[key] === undefined) values[key] = null;
  return JSON.stringify(values, function (this: Record<string, unknown>, key, value: unknown) {
    const input = this[key];
    return input instanceof Date && Number.isFinite(input.valueOf()) ? { [dateTag]: input.toISOString() } : value;
  });
}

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
    const iso = dateValue.safeParse((value as Record<string, unknown>)[dateTag]);
    return iso.success ? new Date(iso.data) : undefined;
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
  const excluded = new Set(['page', 'pageSize', 'sortBy', 'sortOrder', ...fixed]);
  const entries = Object.entries(input).flatMap(([key, value]) => {
    if (excluded.has(key)) return [];
    if (fields) {
      if (!Object.hasOwn(fields, key)) return [];
      if (value === null) return [[key, undefined]];
      const field = fields[key] as z.ZodType;
      const parsed = field.safeParse(typeof value === 'boolean' ? String(value) : value);
      if (!parsed.success && typeof value === 'boolean') {
        const typed = field.safeParse(value);
        return typed.success ? [[key, typed.data]] : [];
      }
      return parsed.success ? [[key, parsed.data]] : [];
    }
    if (!defaults || !Object.hasOwn(defaults as object, key)) return [];
    const parsed = decodeFilterValue(value, (defaults as Record<string, unknown>)[key]);
    return parsed === undefined ? [] : [[key, parsed]];
  });
  return { ...(defaults as object), ...Object.fromEntries(entries) } as T;
}
