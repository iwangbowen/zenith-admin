import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { useReplaceRouterSearch, type ReplaceRouterSearchOptions } from '@/hooks/useReplaceRouterSearch';
import { useListUrl } from '@/hooks/useListUrl';
import { clearListPages, isListStateField, mergeLocalListFields, useLocalListState } from './list-page-state';
import { usePageLocation } from './page-route-context';
import { searchParamsFromLocation } from './router-core';

export interface PageSearchField<T> {
  parse: (raw: string | null) => T;
  serialize: (value: T) => string | null | undefined;
}

export type PageSearchSchema = Record<string, PageSearchField<any>>;
export type PageSearchValues<S extends PageSearchSchema> = {
  [K in keyof S]: ReturnType<S[K]['parse']>;
};

export interface PageSearchUpdateOptions {
  replace?: boolean;
  resetListPages?: true | string | readonly string[];
}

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

/** A numeric field constrained to the choices shown by a control. */
export function numberOptionField(values: readonly number[], defaultValue: number): PageSearchField<number> {
  return {
    parse: (raw) => values.find((value) => String(value) === raw) ?? defaultValue,
    serialize: (value) => (value === defaultValue || !values.includes(value) ? null : String(value)),
  };
}

export function optionalNumberField(
  options: { integer?: boolean; positive?: boolean } = {},
): PageSearchField<number | undefined> {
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
    parse: (raw) => {
      if (raw === 'true' || raw === '1') return true;
      if (raw === 'false' || raw === '0') return false;
      return defaultValue;
    },
    serialize: (value) => (value === defaultValue ? null : String(value)),
  };
}

export function enumField<const T extends string>(values: readonly T[], defaultValue: T): PageSearchField<T> {
  return {
    parse: (raw) => (raw && (values as readonly string[]).includes(raw) ? (raw as T) : defaultValue),
    serialize: (value) => value,
  };
}

export function optionalEnumField<const T extends string>(values: readonly T[]): PageSearchField<T | undefined> {
  return {
    parse: (raw) => (raw && (values as readonly string[]).includes(raw) ? (raw as T) : undefined),
    serialize: (value) => (value === undefined ? null : value),
  };
}

/** 自定义编解码字段：用于看板筛选等需要按动态键/特殊协议序列化的场景。 */
export function customField<T>(config: PageSearchField<T>): PageSearchField<T> {
  return config;
}

/** JSON 编码字段（数组、对象等），解析失败或校验不通过时回退默认值。 */
export function jsonField<T>(defaultValue: T, validate?: (value: unknown) => value is T): PageSearchField<T> {
  return customField({
    parse: (raw) => {
      if (raw === null || raw === '') return defaultValue;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (validate && !validate(parsed)) return defaultValue;
        return parsed as T;
      } catch {
        return defaultValue;
      }
    },
    serialize: (value) => {
      if (value === undefined) return null;
      const serialized = JSON.stringify(value);
      return serialized ?? null;
    },
  });
}

export function stringArrayField(): PageSearchField<string[]> {
  return jsonField<string[]>(
    [],
    (value): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string'),
  );
}

function parseFields<S extends PageSearchSchema>(schema: S, params: URLSearchParams): PageSearchValues<S> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(schema)) {
    result[key] = schema[key]!.parse(params.get(key));
  }
  return result as PageSearchValues<S>;
}

/** 把已声明字段的非法/非规范值回写为规范形式，未声明参数原样保留。 */
export function normalizePageSearch<S extends PageSearchSchema>(schema: S, params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of Object.keys(schema)) {
    const raw = params.get(key);
    if (raw === null) continue;
    const field = schema[key]!;
    const serialized = field.serialize(field.parse(raw));
    if (serialized === null || serialized === undefined) next.delete(key);
    else if (serialized !== raw) next.set(key, serialized);
  }
  return next;
}

function copySearchFields(target: URLSearchParams, source: URLSearchParams, keys: readonly string[]) {
  for (const key of keys) {
    const value = source.get(key);
    if (value === null) target.delete(key);
    else target.set(key, value);
  }
  return target;
}

/** Namespaced filters follow the list preference, including updates that also change a route field. */
function useReplacePageSearch() {
  const replaceSearch = useReplaceRouterSearch();
  const local = useLocalListState();
  const localSearch = local?.search;
  const updateLocal = local?.update;
  const replace = useCallback(
    (apply: (params: URLSearchParams) => URLSearchParams, options: ReplaceRouterSearchOptions) => {
      if (!updateLocal || localSearch === undefined) {
        replaceSearch(apply, options);
        return;
      }
      replaceSearch((address) => {
        const before = mergeLocalListFields(address, localSearch);
        const next = apply(new URLSearchParams(before));
        const changed = [...new Set([...before.keys(), ...next.keys()])].filter(
          (key) => before.get(key) !== next.get(key),
        );
        const listKeys = changed.filter(isListStateField);
        if (listKeys.length) updateLocal((params) => copySearchFields(params, next, listKeys));
        return copySearchFields(
          address,
          next,
          changed.filter((key) => !isListStateField(key)),
        );
      }, options);
    },
    [localSearch, replaceSearch, updateLocal],
  );
  return { localSearch, replace };
}

/**
 * 动态菜单页面级 typed search：保留扁平 URL query 协议，字段通过 schema 做解析/序列化，
 * 更新时只修改 patch 中声明的字段，其余查询参数原样保留。
 */
export function usePageSearch<const S extends PageSearchSchema>(schema: S, options: { canonicalize?: boolean } = {}) {
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  const { pathname, search } = usePageLocation();
  const { localSearch, replace: replaceSearch } = useReplacePageSearch();
  const searchParams = useMemo(() => {
    const address = searchParamsFromLocation(search);
    return localSearch === undefined ? address : mergeLocalListFields(address, localSearch);
  }, [localSearch, search]);
  const values = useMemo(() => parseFields(schema, searchParams), [schema, searchParams]);
  const canonicalize = options.canonicalize ?? true;

  useEffect(() => {
    if (!canonicalize) return;
    replaceSearch(
      (latest) => {
        return normalizePageSearch(schemaRef.current, latest);
      },
      { pathname, replace: true },
    );
  }, [canonicalize, pathname, replaceSearch, schema, searchParams]);

  const set = useCallback(
    (
      patch: Partial<PageSearchValues<S>> | ((prev: PageSearchValues<S>) => Partial<PageSearchValues<S>>),
      setOptions?: PageSearchUpdateOptions,
    ) => {
      replaceSearch(
        (prev) => {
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
          const resetScope = setOptions?.resetListPages;
          if (resetScope && next.toString() !== prev.toString()) clearListPages(next, resetScope);
          return next;
        },
        { pathname, replace: setOptions?.replace ?? false },
      );
    },
    [pathname, replaceSearch],
  );

  const clear = useCallback(
    (setOptions?: { replace?: boolean }) => {
      replaceSearch(
        (current) => {
          for (const key of Object.keys(schemaRef.current)) current.delete(key);
          return current;
        },
        { pathname, replace: setOptions?.replace ?? false },
      );
    },
    [pathname, replaceSearch],
  );

  const has = useCallback((key: keyof S & string) => searchParams.has(key), [searchParams]);

  return { values, set, clear, has };
}

/** A single URL field with the same setter shape as local React state. */
export function usePageSearchValue<T>(key: string, field: PageSearchField<T>, options?: PageSearchUpdateOptions) {
  const schema = useMemo(() => ({ [key]: field }), [key, field]);
  const { values, set } = usePageSearch(schema);
  const { replace, resetListPages } = options ?? {};
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(
    (value) => {
      set((prev) => ({ [key]: typeof value === 'function' ? (value as (current: T) => T)(prev[key] as T) : value }), {
        replace,
        resetListPages,
      });
    },
    [key, replace, resetListPages, set],
  );
  return [values[key] as T, setValue] as const;
}

const positiveId = optionalNumberField({ integer: true, positive: true });

export function useListScope(
  key: string,
  resetListPages: NonNullable<PageSearchUpdateOptions['resetListPages']> = true,
) {
  return usePageSearchValue(key, positiveId, { resetListPages });
}

export function useListKeyword(scope: string) {
  const { keyword, update } = useListUrl(scope);
  const setKeyword = useCallback(
    (value: string) => {
      if (value !== (keyword ?? '')) update({ keyword: value || null, page: null }, true);
    },
    [keyword, update],
  );
  return [keyword ?? '', setKeyword] as const;
}
