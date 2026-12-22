import { Suspense, lazy } from 'react';
import { useRouter } from '@tanstack/react-router';

const Devtools = import.meta.env.DEV && new URLSearchParams(window.location.search).has('tanstack-devtools')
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
