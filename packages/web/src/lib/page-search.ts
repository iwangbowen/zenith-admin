import { useCallback, useMemo, useRef } from 'react';
import { useRawSearchParams, type RawSearchParamsInput } from './router-url-state';

export interface PageSearchField<T> {
  parse: (raw: string | null) => T;
  serialize: (value: T) => string | null | undefined;
}

export type PageSearchSchema = Record<string, PageSearchField<any>>;
export type PageSearchValues<S extends PageSearchSchema> = {
  [K in keyof S]: ReturnType<S[K]['parse']>;
};

export function stringField(defaultValue = ''): PageSearchField<string> {
  return {
    parse: (raw) => raw ?? defaultValue,
    serialize: (value) => (value === '' ? null : value),
  };
}

export function optionalStringField(): PageSearchField<string | undefined> {
  return {
    parse: (raw) => (raw === null || raw === '' ? undefined : raw),
    serialize: (value) => (value ? value : null),
  };
}

export function numberField(defaultValue = 0): PageSearchField<number> {
  return {
    parse: (raw) => {
      if (raw === null || raw === '') return defaultValue;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : defaultValue;
    },
    serialize: (value) => (Number.isFinite(value) ? String(value) : null),
  };
}

export function optionalNumberField(options: { integer?: boolean; positive?: boolean } = {}): PageSearchField<number | undefined> {
  return {
    parse: (raw) => {
      if (raw === null || raw === '') return undefined;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return undefined;
      if (options.integer && !Number.isInteger(parsed)) return undefined;
      if (options.positive && parsed <= 0) return undefined;
      return parsed;
    },
    serialize: (value) => (value === undefined || value === null || !Number.isFinite(value) ? null : String(value)),
  };
}

export function booleanField(defaultValue = false): PageSearchField<boolean> {
  return {
    parse: (raw) => (raw === null ? defaultValue : raw === 'true' || raw === '1'),
    serialize: (value) => (value ? 'true' : null),
  };
}

export function enumField<const T extends string>(values: readonly T[], defaultValue: T): PageSearchField<T> {
  return {
    parse: (raw) => (raw && (values as readonly string[]).includes(raw) ? raw as T : defaultValue),
    serialize: (value) => value,
  };
}

export function optionalEnumField<const T extends string>(values: readonly T[]): PageSearchField<T | undefined> {
  return {
    parse: (raw) => (raw && (values as readonly string[]).includes(raw) ? raw as T : undefined),
    serialize: (value) => (value === undefined ? null : value),
  };
}

function parseFields<S extends PageSearchSchema>(schema: S, params: URLSearchParams): PageSearchValues<S> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(schema)) {
    result[key] = schema[key]!.parse(params.get(key));
  }
  return result as PageSearchValues<S>;
}

/**
 * 动态菜单页面级 typed search：保留扁平 URLSearchParams 协议，字段通过 schema 做解析/序列化，
 * 更新时只修改 patch 中声明的字段，其余查询参数原样保留。
 */
export function usePageSearch<const S extends PageSearchSchema>(schema: S) {
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  const [searchParams, setSearchParams] = useRawSearchParams();
  const values = useMemo(() => parseFields(schema, searchParams), [schema, searchParams]);

  const set = useCallback((patch: Partial<PageSearchValues<S>> | ((prev: PageSearchValues<S>) => Partial<PageSearchValues<S>>), options?: { replace?: boolean }) => {
    setSearchParams((prev) => {
      const schemaNow = schemaRef.current;
      const current = parseFields(schemaNow, prev);
      const resolved = typeof patch === 'function' ? patch(current) : patch;
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(resolved)) {
        const field = schemaNow[key];
        if (!field) continue;
        const serialized = field.serialize(value);
        if (serialized === null || serialized === undefined) next.delete(key);
        else next.set(key, serialized);
      }
      return next;
    }, { replace: options?.replace });
  }, [setSearchParams]);

  const clear = useCallback((options?: { replace?: boolean }) => {
    setSearchParams(new URLSearchParams(), { replace: options?.replace });
  }, [setSearchParams]);

  const setRaw = useCallback((next: RawSearchParamsInput, options?: { replace?: boolean }) => {
    setSearchParams(next, { replace: options?.replace });
  }, [setSearchParams]);

  return { values, set, clear, setRaw, raw: searchParams };
}
