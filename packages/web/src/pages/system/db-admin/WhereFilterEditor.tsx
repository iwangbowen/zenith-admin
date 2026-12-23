import { lazy, Suspense, useEffect, useRef } from 'react';
import { Spin } from '@douyinfe/semi-ui';
import type { editor as MonacoEditorApi, Position } from 'monaco-editor';
import type { DbAdminColumn } from '@zenith/shared/ops';
import type { OnMount } from '@/lib/monaco-editor';

const MonacoEditor = lazy(() => import('@/lib/monaco-editor'));

export function WhereFilterEditor({
  columns,
  theme,
  value,
  disabled,
  onChange,
}: Readonly<{
  columns: readonly DbAdminColumn[];
  theme: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  const completion = useRef<{ dispose: () => void } | null>(null);
  useEffect(() => () => completion.current?.dispose(), []);
  const handleMount: OnMount = (editor, monaco) => {
    const target = editor.getModel();
    completion.current?.dispose();
    completion.current = monaco.languages.registerCompletionItemProvider('sql', {
      provideCompletionItems(model: MonacoEditorApi.ITextModel, position: Position) {
        if (model !== target) return { suggestions: [] };
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        return {
          suggestions: columns.map((column) => ({
            label: column.name,
            detail: column.dataType,
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: `"${column.name.replaceAll('"', '""')}"`,
            range,
          })),
        };
      },
    });
  };
  return (
    <div className="db-admin-where-editor">
      <Suspense fallback={<Spin />}>
        <MonacoEditor
          defaultLanguage="sql"
          theme={theme}
          height="220px"
          value={value}
          onChange={(next) => onChange(next ?? '')}
          onMount={handleMount}
          options={{
            ariaLabel: 'WHERE 条件',
            readOnly: disabled,
            minimap: { enabled: false },
            renderLineHighlight: 'none',
            wordWrap: 'on',
            automaticLayout: true,
          }}
        />
      </Suspense>
    </div>
  );
}
