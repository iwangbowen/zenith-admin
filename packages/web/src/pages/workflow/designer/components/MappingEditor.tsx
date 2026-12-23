import { Button, Select, Typography } from '@douyinfe/semi-ui';
import { Plus, Trash2 } from 'lucide-react';
import { asMappingPairs } from './node-config-helpers';

export interface MappingOption {
  key: string;
  label: string;
}

/**
 * 子流程字段映射编辑器（结构化键值对）。
 * - leftOptions / rightOptions 为可选下拉项；allowCreate 允许自定义输入
 * - 通过 onChange 回传 Record<string,string>
 */
export function MappingEditor({
  value,
  onChange,
  leftOptions,
  rightOptions,
  leftPlaceholder,
  rightPlaceholder,
  addText,
}: Readonly<{
  value: unknown;
  onChange: (next: Record<string, string>) => void;
  leftOptions: MappingOption[];
  rightOptions: MappingOption[];
  leftPlaceholder: string;
  rightPlaceholder: string;
  addText: string;
}>) {
  const pairs = asMappingPairs(value);
  const emit = (next: Array<[string, string]>) => {
    const obj: Record<string, string> = {};
    for (const [k, val] of next) {
      if (k && k.trim()) obj[k.trim()] = val;
    }
    onChange(obj);
  };
  const updateAt = (idx: number, side: 0 | 1, v: string) => {
    const next = pairs.map((p) => [...p] as [string, string]);
    if (!next[idx]) return;
    next[idx][side] = v;
    emit(next);
  };
  const removeAt = (idx: number) => emit(pairs.filter((_, i) => i !== idx));
  const add = () => emit([...pairs, ['', '']]);
  const toOptionList = (opts: MappingOption[]) =>
    opts.map((o) => ({ value: o.key, label: o.label === o.key ? o.key : `${o.label} (${o.key})` }));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {pairs.length === 0 && (
        <Typography.Text type="tertiary" size="small">
          暂无映射，点击下方按钮添加
        </Typography.Text>
      )}
      {pairs.map(([k, val], idx) => (
        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Select
            value={k || undefined}
            onChange={(v) => updateAt(idx, 0, (v as string) ?? '')}
            placeholder={leftPlaceholder}
            optionList={toOptionList(leftOptions)}
            style={{ flex: 1 }}
            filter
            allowCreate
            size="small"
          />
          <Typography.Text type="tertiary">←</Typography.Text>
          <Select
            value={val || undefined}
            onChange={(v) => updateAt(idx, 1, (v as string) ?? '')}
            placeholder={rightPlaceholder}
            optionList={toOptionList(rightOptions)}
            style={{ flex: 1 }}
            filter
            allowCreate
            size="small"
          />
          <Button
            theme="borderless"
            type="danger"
            size="small"
            icon={<Trash2 size={14} />}
            onClick={() => removeAt(idx)}
          />
        </div>
      ))}
      <Button
        theme="borderless"
        size="small"
        icon={<Plus size={14} />}
        onClick={add}
        style={{ alignSelf: 'flex-start' }}
      >
        {addText}
      </Button>
    </div>
  );
}
