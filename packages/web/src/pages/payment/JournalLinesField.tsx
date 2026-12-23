import { ArrayField, Button, Form } from '@douyinfe/semi-ui';
import { Plus, Trash2 } from 'lucide-react';

export function JournalLinesField({
  accountOptions,
}: Readonly<{ accountOptions: Array<{ value: number; label: string }> }>) {
  return (
    <ArrayField field="lines">
      {({ add, arrayFields }) => (
        <div className="payment-journal-lines">
          <div className="payment-journal-lines__header" aria-hidden="true">
            <span>账本账户</span>
            <span>借方金额（最小单位）</span>
            <span>贷方金额（最小单位）</span>
            <span>摘要</span>
            <span />
          </div>
          {arrayFields.map(({ field, key, remove }, index) => (
            <div key={`${key}-${index}`} className="payment-journal-lines__row">
              <Form.Select
                field={`${field}[accountId]`}
                noLabel
                filter
                placeholder={`第 ${index + 1} 行账户`}
                optionList={accountOptions}
                rules={[{ required: true, message: '请选择账户' }]}
              />
              <Form.Input
                field={`${field}[debitAmount]`}
                noLabel
                initValue="0"
                placeholder="0"
                rules={[{ pattern: /^(0|[1-9]\d*)$/, message: '请输入非负整数' }]}
              />
              <Form.Input
                field={`${field}[creditAmount]`}
                noLabel
                initValue="0"
                placeholder="0"
                rules={[{ pattern: /^(0|[1-9]\d*)$/, message: '请输入非负整数' }]}
              />
              <Form.Input field={`${field}[memo]`} noLabel maxLength={256} placeholder="分录摘要" />
              <Button
                type="danger"
                theme="borderless"
                icon={<Trash2 size={15} />}
                aria-label="删除分录行"
                disabled={arrayFields.length <= 2}
                onClick={() => remove()}
              />
            </div>
          ))}
          <Button
            theme="light"
            icon={<Plus size={15} />}
            disabled={arrayFields.length >= 100}
            onClick={() => add()}
            className="payment-journal-lines__add"
          >
            添加分录行
          </Button>
        </div>
      )}
    </ArrayField>
  );
}
