import { Suspense, lazy } from 'react';
import { useRouter } from '@tanstack/react-router';

/** 是否启用 TanStack Router Devtools：仅开发模式且显式带 `?tanstack-devtools` 查询参数。 */
export function isRouterDevtoolsEnabled(search: string, isDev = import.meta.env.DEV): boolean {
  return Boolean(isDev && new URLSearchParams(search).has('tanstack-devtools'));
}

function readCurrentSearch(): string {
  if (typeof window !== 'undefined') return window.location.search;
  if (typeof globalThis.location !== 'undefined') return globalThis.location.search;
  return '';
}

// 保留直接的 `import.meta.env.DEV &&` 条件，确保生产构建能静态消除 Devtools 动态 import。
const Devtools =
  import.meta.env.DEV && isRouterDevtoolsEnabled(readCurrentSearch(), true)
    ? lazy(async () => {
        const module = await import('@tanstack/react-router-devtools');
        return { default: module.TanStackRouterDevtools };
      })
    : null;

/** 开发模式下通过 ?tanstack-devtools 按需加载 TanStack Router Devtools；生产构建不包含该面板。 */
export function RouterDevtoolsHost() {
  const router = useRouter();
  if (!Devtools) return null;
  return (
    <Suspense fallback={null}>
      <Devtools router={router} position="bottom-right" initialIsOpen={false} />
    </Suspense>
  );
}
