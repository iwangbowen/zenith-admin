/**
 * vmForks 下的 structuredClone 替身。
 *
 * Vitest 的 vm pool 会把 Node 宿主的 structuredClone 注入 VM 上下文；
 * 宿主函数生成的 Array / Date / Object 使用宿主 realm 的原型，
 * 在 VM 代码里与 VM realm 的构造函数不匹配（instanceof Date、isDeepStrictEqual 等会失败）。
 * 这里在当前 VM realm 内递归克隆，行为与 forks 进程中同 realm 的 structuredClone 对齐。
 */
const nativeStructuredClone = globalThis.structuredClone?.bind(globalThis);

function createInRealm<T>(value: T, seen: WeakMap<object, unknown>): T {
  if (value === null || typeof value !== 'object') return value;
  const object = value as object;
  const input: unknown = value;
  const cached = seen.get(object);
  if (cached !== undefined) return cached as T;

  const tag = Object.prototype.toString.call(value);
  if (tag === '[object Date]') {
    return new Date((input as Date).getTime()) as T;
  }
  if (tag === '[object RegExp]') {
    const source = input as RegExp;
    const cloned = new RegExp(source.source, source.flags);
    cloned.lastIndex = source.lastIndex;
    return cloned as T;
  }
  if (Array.isArray(input)) {
    const cloned: unknown[] = [];
    seen.set(object, cloned);
    for (const item of input) cloned.push(createInRealm(item, seen));
    return cloned as T;
  }
  if (tag === '[object Map]') {
    const cloned = new Map<unknown, unknown>();
    seen.set(object, cloned);
    for (const [key, item] of input as Map<unknown, unknown>) {
      cloned.set(createInRealm(key, seen), createInRealm(item, seen));
    }
    return cloned as T;
  }
  if (tag === '[object Set]') {
    const cloned = new Set<unknown>();
    seen.set(object, cloned);
    for (const item of input as Set<unknown>) cloned.add(createInRealm(item, seen));
    return cloned as T;
  }
  if (tag === '[object ArrayBuffer]') {
    const source = input as ArrayBuffer;
    const copied = new Uint8Array(source.byteLength);
    copied.set(new Uint8Array(source));
    return copied.buffer as T;
  }
  if (tag === '[object DataView]') {
    const source = input as DataView;
    const buffer = createInRealm(source.buffer, seen) as ArrayBuffer;
    return new DataView(buffer, source.byteOffset, source.byteLength) as T;
  }
  if (ArrayBuffer.isView(input)) {
    const Ctor = (globalThis as Record<string, unknown>)[tag.slice(8, -1)] as
      | (new (source: ArrayBufferLike) => ArrayBufferView)
      | undefined;
    if (Ctor) {
      const source = input as ArrayBufferView;
      const buffer = createInRealm(source.buffer, seen) as ArrayBuffer;
      return new Ctor(buffer) as T;
    }
  }
  if (tag === '[object Object]' || tag === '[object Error]') {
    const cloned: Record<string, unknown> = {};
    seen.set(object, cloned);
    for (const key of Object.keys(object)) {
      cloned[key] = createInRealm((input as Record<string, unknown>)[key], seen);
    }
    if (tag === '[object Error]') {
      const source = input as Error;
      Object.setPrototypeOf(cloned, Object.getPrototypeOf(new Error(source.message)));
      (cloned as unknown as Error).name = source.name;
      (cloned as unknown as Error).message = source.message;
      (cloned as unknown as Error).stack = source.stack;
    }
    return cloned as T;
  }
  // 未覆盖的可克隆类型（Blob 等）退回宿主实现，保证行为不缺失；普通测试数据不应走到这里。
  return (nativeStructuredClone ? nativeStructuredClone(value) : value) as T;
}

export function installRealmStructuredClone(): void {
  if (!nativeStructuredClone) return;
  Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    writable: true,
    value: <T>(value: T): T => createInRealm(value, new WeakMap()),
  });
}
