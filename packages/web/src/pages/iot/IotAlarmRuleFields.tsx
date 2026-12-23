import { Form, withField } from '@douyinfe/semi-ui';
import UserSelect from '@/components/UserSelect';
import { IotDeviceSelectField, IotProductSelectField } from './components/IotSelectors';
import { IOT_ALARM_LEVEL_OPTIONS, IOT_ALARM_RULE_TYPE_OPTIONS } from '@zenith/shared/iot';
import { IotEventSelectField, IotPropertyConditionFields } from './components/ThingModelFields';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';

const FormUserSelect = withField(UserSelect);

/** 规则表单体：按所选产品加载物模型联想，按规则类型切换条件字段 */
export function RuleFormBody({ isEdit, values }: Readonly<{ isEdit: boolean; values: Record<string, unknown> }>) {
  const productId = (values.productId as number | undefined) ?? null;
  const ruleType = (values.ruleType as string | undefined) ?? 'threshold';

  return (
    <>
      <Form.Input
        field="name"
        label="规则名称"
        placeholder="如：机房温度过高"
        rules={[{ required: true, message: '规则名称不能为空' }]}
      />
      <IotProductSelectField isEdit={isEdit} />
      <IotDeviceSelectField productId={productId} />
      <Form.RadioGroup
        field="ruleType"
        label="规则类型"
        disabled={isEdit}
        extraText={isEdit ? '规则类型不可变更' : undefined}
      >
        {IOT_ALARM_RULE_TYPE_OPTIONS.map((o) => (
          <Form.Radio key={o.value} value={o.value}>
            {o.label}
          </Form.Radio>
        ))}
      </Form.RadioGroup>

      {ruleType === 'threshold' && <IotPropertyConditionFields productId={productId} includeConsecutiveCount />}
      {ruleType === 'offline' && (
        <Form.InputNumber
          field="offlineMinutes"
          label="离线时长（分钟）"
          min={1}
          max={10080}
          style={{ width: 200 }}
          rules={[{ required: true, message: '请填写离线时长' }]}
          extraText="设备离线超过该时长触发告警，上线自动恢复"
        />
      )}
      {ruleType === 'event' && <IotEventSelectField productId={productId} />}

      <Form.Select
        field="level"
        label="告警级别"
        style={{ width: 200 }}
        optionList={IOT_ALARM_LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
      />
      <FormUserSelect
        field="notifyUserIds"
        label="通知接收人"
        multiple
        placeholder="选择接收告警通知的用户"
        extraText="通过通知中心派发（站内信默认开启，用户可自行订阅邮件等渠道）；不选则只记录告警"
      />
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <Form.InputNumber
          field="escalateAfterMinutes"
          label="升级时长（分钟）"
          min={1}
          max={1440}
          style={{ width: 160 }}
          showClear
          extraText="触发后超时未认领/未恢复即升级通知；留空 = 不升级"
        />
      </div>
      <FormUserSelect
        field="escalateUserIds"
        label="升级接收人"
        multiple
        placeholder="如值班主管（配置升级时长后必选）"
      />
      <FormStatusRadioGroup />
    </>
  );
}
