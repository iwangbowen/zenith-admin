/**
 * 路由层服务模块懒加载。
 *
 * 路由文件与 OpenAPI 元数据仍由契约静态注册；服务模块只在首次命中对应 handler 时加载，
 * 避免启动期把全部业务服务与其重依赖打进入口模块图。仅包装异步服务函数：
 * `export async function foo(...)`；同步映射 / 常量 / 类型保持静态导入。
 *
 * ```ts
 * const { listXxx, getXxx } = lazyService(() => import('../../services/domain/xxx.service'));
 * ```
 */
export function lazyService<M extends object>(load: () => Promise<M>): M {
  let modulePromise: Promise<M> | null = null;
  const getModule = () => (modulePromise ??= load());
  const wrappers = new Map<PropertyKey, unknown>();

  return new Proxy({} as M, {
    get(_target, property) {
      if (typeof property !== 'string') return undefined;
      let wrapper = wrappers.get(property);
      if (!wrapper) {
        wrapper = async (...args: unknown[]) => {
          const mod = (await getModule()) as Record<string, unknown>;
          const fn = mod[property];
          if (typeof fn !== 'function') {
            throw new Error(`lazyService: export "${property}" 不是函数`);
          }
          return (fn as (...input: unknown[]) => unknown)(...args);
        };
        wrappers.set(property, wrapper);
      }
      return wrapper;
    },
  });
}
