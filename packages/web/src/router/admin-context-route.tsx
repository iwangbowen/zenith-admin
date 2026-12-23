import { useEffect, useState } from 'react';
import FullPageRetry from '@/components/FullPageRetry';
import PageLoading from '@/components/PageLoading';
import { loadPageRegistry, readPageRegistry } from '@/lib/shell-prefetch';
import NotFoundOrForbidden from '@/layouts/admin/NotFoundOrForbidden';

function LazyRegistryContextPage({ component }: Readonly<{ component: string }>) {
  const [registry, setRegistry] = useState(readPageRegistry);
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (registry) return;
    let cancelled = false;
    setError(undefined);
    void loadPageRegistry().then(
      (next) => {
        if (!cancelled) setRegistry(next);
      },
      (reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, registry]);

  if (error) {
    return (
      <FullPageRetry
        title="页面组件加载失败"
        description="请重试加载页面组件。"
        error={error}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  if (!registry) return <PageLoading inline />;
  const Component = registry.lazyPageComponent(component);
  if (!Component) return <NotFoundOrForbidden />;
  return <Component />;
}

/** 固定业务深链（权限受控的隐藏详情页）的懒加载页面组件。 */
export default function AdminContextRoutePage({ component }: Readonly<{ component: string }>) {
  return <LazyRegistryContextPage component={component} />;
}
