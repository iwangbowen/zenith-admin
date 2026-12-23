export function isChunkLoadError(error: Error): boolean {
  return (
    error.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(
      error.message,
    )
  );
}

export function RouteErrorFallback({ error, reset }: Readonly<{ error: unknown; reset: () => void }>) {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string' && error
        ? error
        : '当前路由遇到意外错误，请重试。';
  const reload = error instanceof Error && isChunkLoadError(error);
  return (
    <div style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div>
        <h3 style={{ margin: '0 0 8px', fontSize: 18 }}>页面加载出错</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--semi-color-text-2)' }}>{message}</p>
        <button
          type="button"
          onClick={reload ? () => globalThis.location.reload() : reset}
          style={{
            border: 'none',
            borderRadius: 'var(--semi-border-radius-medium)',
            padding: '8px 16px',
            cursor: 'pointer',
            background: 'var(--semi-color-primary)',
            color: '#fff',
          }}
        >
          重试
        </button>
      </div>
    </div>
  );
}

export function RouteNotFoundFallback() {
  const homeHref = import.meta.env.BASE_URL || '/';
  return (
    <div style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div>
        <h3 style={{ margin: '0 0 8px', fontSize: 18 }}>页面不存在</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--semi-color-text-2)' }}>您访问的页面不存在或已被移除。</p>
        <a href={homeHref} style={{ color: 'var(--semi-color-primary)' }}>
          返回首页
        </a>
      </div>
    </div>
  );
}
