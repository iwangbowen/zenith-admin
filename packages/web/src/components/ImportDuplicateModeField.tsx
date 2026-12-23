import { Form, Radio, RadioGroup } from '@douyinfe/semi-ui';
import type { ImportDuplicateMode } from '@zenith/shared/tasks';

export function ImportDuplicateModeField({
  value,
  onChange,
}: Readonly<{
  value: ImportDuplicateMode;
  onChange: (value: ImportDuplicateMode) => void;
}>) {
  return (
    <Form.Slot labelPosition="left" label={{ text: '重复记录', width: 128 }} style={{ paddingBlock: 0 }}>
      <RadioGroup
        aria-label="重复记录"
        value={value}
        onChange={(event) => onChange(event.target.value as ImportDuplicateMode)}
      >
        <Radio value="error">报错并保留错误行</Radio>
        <Radio value="skip">跳过重复行并继续</Radio>
      </RadioGroup>
    </Form.Slot>
  );
}
