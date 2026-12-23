import { useState } from 'react';
import { Form, Tabs, TabPane, Toast, Typography } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import type { IotFirmware } from '@zenith/shared/iot';
import AppModal from '@/components/AppModal';
import { abortSubmit } from '@/lib/abort-submit';
import { useCreateIotOtaTask } from '@/hooks/queries/iot-ota';
import { useIotDeviceOptions, useIotGroupOptions } from './components/IotSelectors';

const { Text } = Typography;

// ─── 发起升级弹窗（固件页签触发，创建后切到任务页签）──────────────────────────
export function CreateOtaTaskModal({
  firmware,
  onClose,
  onCreated,
}: Readonly<{
  firmware: IotFirmware;
  onClose: () => void;
  onCreated: () => void;
}>) {
  const [formApi, setFormApi] = useState<FormApi | null>(null);
  const createMutation = useCreateIotOtaTask();
  const { items: groups } = useIotGroupOptions();
  const { items: deviceItems } = useIotDeviceOptions(firmware.productId);
  const deviceOptions = deviceItems
    .filter((d) => d.firmwareVersion !== firmware.version)
    .map((d) => ({ value: d.id, label: `${d.name}（${d.sn}）` }));
  const [target, setTarget] = useState<'all' | 'group' | 'devices'>('all');

  async function handleSubmit() {
    if (!formApi) abortSubmit();
    let values: Record<string, unknown>;
    try {
      values = (await formApi.validate()) as Record<string, unknown>;
    } catch {
      abortSubmit();
    }
    await createMutation.mutateAsync({
      body: {
        firmwareId: firmware.id,
        allDevices: target === 'all' ? true : undefined,
        groupId: target === 'group' ? (values.groupId as number) : undefined,
        deviceIds: target === 'devices' ? (values.deviceIds as number[]) : undefined,
        timeoutMinutes: (values.timeoutMinutes as number) || 30,
        batchSize: (values.batchSize as number | undefined) ?? null,
        failureThreshold: (values.failureThreshold as number | undefined) ?? null,
      },
    });
    Toast.success('升级任务已创建，可在「升级任务」页签跟进进度');
    onClose();
    onCreated();
  }

  return (
    <AppModal
      title={`发起升级 · v${firmware.version}`}
      visible
      onCancel={onClose}
      onOk={handleSubmit}
      okButtonProps={{ loading: createMutation.isPending }}
      width={560}
      closeOnEsc
    >
      <Form
        key={firmware.id}
        labelPosition="left"
        labelWidth={100}
        getFormApi={(api) => setFormApi(api)}
        initValues={{ timeoutMinutes: 30 }}
      >
        <Form.Slot label="升级范围">
          <Tabs type="button" collapsible="auto" activeKey={target} onChange={(k) => setTarget(k as typeof target)}>
            <TabPane tab="产品全部设备" itemKey="all" />
            <TabPane tab="按分组" itemKey="group" />
            <TabPane tab="选设备" itemKey="devices" />
          </Tabs>
        </Form.Slot>
        {target === 'group' && (
          <Form.Select
            field="groupId"
            label="目标分组"
            placeholder="选择分组"
            style={{ width: '100%' }}
            optionList={groups.map((g) => ({ value: g.id, label: `${g.name}（${g.deviceCount ?? 0} 台）` }))}
            rules={[{ required: true, message: '请选择分组' }]}
          />
        )}
        {target === 'devices' && (
          <Form.Select
            field="deviceIds"
            label="目标设备"
            placeholder="选择设备（可多选）"
            multiple
            showClear
            style={{ width: '100%' }}
            maxTagCount={2}
            showRestTagsPopover
            optionList={deviceOptions}
            rules={[{ required: true, message: '请选择目标设备' }]}
          />
        )}
        <Form.InputNumber
          field="timeoutMinutes"
          label="超时(分钟)"
          min={5}
          max={1440}
          style={{ width: 160 }}
          extraText="超过该时长未完成的设备判为失败"
        />
        <div style={{ display: 'flex', gap: 12 }}>
          <Form.InputNumber
            field="batchSize"
            label="灰度批次"
            min={1}
            max={10000}
            showClear
            hideButtons
            style={{ width: 140 }}
            placeholder="留空 = 全量"
            extraText="首批 N 台，手动放量推进"
          />
          <Form.InputNumber
            field="failureThreshold"
            label="熔断阈值(%)"
            min={1}
            max={100}
            showClear
            hideButtons
            style={{ width: 140 }}
            placeholder="留空 = 不熔断"
            extraText="已放量批失败率达标即自动暂停"
          />
        </div>
        <Text type="tertiary" size="small">
          仅产品匹配、已启用且版本不同的设备会进入任务；WS 在线设备立即推送，离线设备心跳时补收。
        </Text>
      </Form>
    </AppModal>
  );
}
