import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent } from 'react';
import { JsonViewer, withField } from '@douyinfe/semi-ui';
import { useEventCallback } from '@/hooks/useEventCallback';

interface JsonEditorProps {
  value?: string | null;
  onChange?: (value: string) => void;
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void;
  height?: number;
  disabled?: boolean;
  style?: CSSProperties;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-required'?: boolean;
  'aria-invalid'?: boolean;
}

export const JsonEditor = memo(function JsonEditor({
  value,
  onChange,
  onBlur,
  height = 220,
  disabled,
  style,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  'aria-required': required,
  'aria-invalid': invalid,
}: Readonly<JsonEditorProps>) {
  const text = value ?? '';
  const viewerRef = useRef<JsonViewer>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState({ initialValue: text, revision: 0 });
  const handleChange = useEventCallback((next: string) => onChange?.(next));

  useLayoutEffect(() => {
    // Semi 重设 value 时会重建编辑器。只有外部替换内容时才更新初始值。
    if (viewerRef.current?.getValue() !== text) {
      setEditor(previous => ({ initialValue: text, revision: previous.revision + 1 }));
    }
  }, [text]);

  useLayoutEffect(() => {
    const editable = rootRef.current?.querySelector('[contenteditable="true"]');
    if (!editable) return;
    editable.setAttribute('role', 'textbox');
    editable.setAttribute('aria-multiline', 'true');
    const attributes = {
      'aria-label': label,
      'aria-labelledby': labelledBy,
      'aria-describedby': describedBy,
      'aria-required': required === undefined ? undefined : String(required),
      'aria-invalid': invalid === undefined ? undefined : String(invalid),
    };
    for (const [name, content] of Object.entries(attributes)) {
      if (content) editable.setAttribute(name, content);
      else editable.removeAttribute(name);
    }
  }, [editor, disabled, label, labelledBy, describedBy, required, invalid]);

  return (
    <div
      ref={rootRef}
      data-sensitive=""
      style={{ width: '100%', minWidth: 0, ...style }}
      onBlur={onBlur && (event => {
        if (!event.currentTarget.contains(event.relatedTarget)) onBlur(event);
      })}
    >
      <JsonViewer
        key={editor.revision}
        ref={viewerRef}
        value={editor.initialValue}
        onChange={handleChange}
        height={height}
        width="100%"
        limitSearchButtonBounds
        options={{ readOnly: disabled ?? false, autoWrap: true }}
      />
    </div>
  );
});

export const FormJsonEditor = withField(JsonEditor);
