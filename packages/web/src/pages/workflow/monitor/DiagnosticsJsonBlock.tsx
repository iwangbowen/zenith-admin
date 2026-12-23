import { lazy, Suspense } from 'react';
import { Spin } from '@douyinfe/semi-ui';

const JsonViewer = lazy(() => import('@douyinfe/semi-ui/lib/es/jsonViewer'));

/** 诊断 JSON 只读块：按需加载 JsonViewer，空值直接占位。 */
export default function DiagnosticsJsonBlock({ value }: { value: unknown }) {
  if (value == null) {
    return <div style={{ padding: 24, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>暂无数据</div>;
  }
  return (
    <Suspense
      fallback={
        <div style={{ textAlign: 'center', padding: 40 }}>
          <Spin />
        </div>
      }
    >
      <JsonViewer
        value={JSON.stringify(value, null, 2)}
        width="100%"
        height={400}
        showSearch
        options={{ readOnly: true, autoWrap: true, formatOptions: { tabSize: 2 } }}
      />
    </Suspense>
  );
}
