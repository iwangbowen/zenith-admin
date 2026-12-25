import { resolveDbScope, type DbScope } from './scope';

export class MissingDbScopeError extends Error {
  constructor(operation = 'query') {
    super(`数据库访问缺少租户作用域（${operation}）：请通过 HTTP 认证上下文或 withDbScope() 执行`);
    this.name = 'MissingDbScopeError';
  }
}

/** 当前同步上下文必须能解析出数据库作用域，否则 fail-closed。 */
export function requireDbScope(operation = 'query'): DbScope {
  const scope = resolveDbScope();
  if (!scope) throw new MissingDbScopeError(operation);
  return scope;
}

type PendingStatement = Promise<unknown> & {
  values?: () => Promise<unknown>;
};

type UnsafeFn = (query: unknown, params?: unknown[], options?: unknown) => unknown;

type ReservedLike = {
  unsafe: UnsafeFn;
  release: () => void;
};

type TxLike = {
  unsafe: UnsafeFn;
};

function scopeArgs(scope: DbScope) {
  return [
    scope.mode,
    scope.mode === 'tenant' ? String(scope.tenantId) : '',
    scope.mode === 'tenant' && scope.actorUserId != null ? String(scope.actorUserId) : '',
  ] as const;
}

async function setSessionScope(reserved: ReservedLike, scope: DbScope) {
  await reserved.unsafe(
    "select set_config('app.tenant_scope', $1, false), set_config('app.tenant_id', $2, false), set_config('app.actor_user_id', $3, false)",
    [...scopeArgs(scope)],
  );
}

async function setTransactionScope(tx: TxLike, scope: DbScope) {
  await tx.unsafe(
    "select set_config('app.tenant_scope', $1, true), set_config('app.tenant_id', $2, true), set_config('app.actor_user_id', $3, true)",
    [...scopeArgs(scope)],
  );
}

function isCallback(value: unknown): value is (tx: unknown) => unknown {
  return typeof value === 'function';
}

export interface ScopedPgClientOptions {
  /**
   * true：仅用于原始 pgClient.begin（控制台 / db-admin），在 BEGIN 后立即 SET LOCAL 上下文；
   * false：用于 Drizzle，事务上下文由 db/index.ts 在 Drizzle 的 SET TRANSACTION 之后注入。
   */
  scopeBegin?: boolean;
}

/**
 * 为底层 postgres.js 客户端增加 RLS 上下文：
 * - 独立查询：从池中预留独占连接，设置会话级 GUC 后执行查询，结束时重置并归还；
 * - 事务：由 `scopeBegin` 选项决定注入方式，避免在 Drizzle `SET TRANSACTION` 之前执行任何语句。
 *
 * 每次查询/事务开始前都会显式覆盖 app.tenant_scope / app.tenant_id / app.actor_user_id 三个 GUC（含空值），
 * 因此池化连接即使残留上一次会话值，也不会被任何未经作用域包装的查询读到；基础连接池不对外暴露。
 */
export function createScopedPgClient<T extends object>(client: T, options: ScopedPgClientOptions = {}): T {
  const reserveFn = (client as { reserve?: () => Promise<ReservedLike> | ReservedLike }).reserve;
  if (typeof reserveFn !== 'function') throw new Error('createScopedPgClient: 驱动缺少 reserve()');
  const reserve = (): Promise<ReservedLike> =>
    Promise.resolve(Reflect.apply(reserveFn, client, []) as Promise<ReservedLike> | ReservedLike);

  const runScoped = async (
    mode: 'default' | 'values',
    query: unknown,
    params?: unknown,
    queryOptions?: unknown,
  ): Promise<unknown> => {
    const scope = resolveDbScope();
    if (!scope) throw new MissingDbScopeError(mode === 'values' ? 'values' : 'unsafe');
    const reserved = await reserve();
    try {
      await setSessionScope(reserved, scope);
      const pending = reserved.unsafe(query, params as unknown[] | undefined, queryOptions) as PendingStatement;
      if (mode === 'values' && pending?.values) return await pending.values();
      return await pending;
    } finally {
      reserved.release();
    }
  };

  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'unsafe') {
        return (query: unknown, params?: unknown, queryOptions?: unknown) => {
          let defaultPromise: Promise<unknown> | undefined;
          const settled = (mode: 'default' | 'values') => {
            if (mode === 'values') return runScoped('values', query, params, queryOptions);
            defaultPromise ??= runScoped('default', query, params, queryOptions);
            return defaultPromise;
          };
          return {
            values: () => settled('values'),
            execute: () => settled('default'),
            then: (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
              settled('default').then(onFulfilled, onRejected),
            catch: (onRejected?: (reason: unknown) => unknown) => settled('default').catch(onRejected),
            finally: (onFinally?: () => void) => settled('default').finally(onFinally),
          };
        };
      }
      if (property === 'begin' && options.scopeBegin) {
        const begin = Reflect.get(target, property, receiver);
        if (typeof begin !== 'function') return begin;
        return (...args: unknown[]) => {
          const scope = resolveDbScope();
          if (!scope) throw new MissingDbScopeError('begin');
          const callbackIndex = args.findIndex(isCallback);
          if (callbackIndex < 0) return Reflect.apply(begin, target, args);
          const callback = args[callbackIndex] as (tx: TxLike) => unknown;
          const mappedArgs = [...args];
          mappedArgs[callbackIndex] = async (tx: TxLike) => {
            await setTransactionScope(tx, scope);
            return callback(tx);
          };
          return Reflect.apply(begin, target, mappedArgs);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
