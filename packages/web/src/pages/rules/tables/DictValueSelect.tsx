/** 字典绑定输入控件（原 RuleTablesPage.tsx 内嵌）。 */
import { useDictItems } from '@/hooks/useDictItems';
import { Select } from '@douyinfe/semi-ui';

/** 字典绑定输入的测试/用例控件（组件封装保证 hooks 数量稳定） */
export function DictValueSelect({
  dictCode,
  value,
  onChange,
  placeholder,
  size,
}: Readonly<{
  dictCode: string;
  value: unknown;
  onChange: (v: string | undefined) => void;
  placeholder?: string;
  size?: 'small' | 'default';
}>) {
  const { options } = useDictItems(dictCode);
  return (
    <Select
      size={size}
      value={value == null || value === '' ? undefined : String(value)}
      onChange={(v) => onChange(v == null ? undefined : String(v))}
      optionList={options}
      showClear
      filter
      placeholder={placeholder}
      style={{ width: '100%' }}
    />
  );
}
