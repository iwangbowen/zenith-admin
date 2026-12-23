import { useEffect, useState } from 'react';
import { Button, Form, Select, Input, InputNumber, Toast, Typography, Space } from '@douyinfe/semi-ui';
import { workflowInstanceOpsContract } from '@zenith/shared/workflow';
import { useApiMutation } from '@/lib/contract-query';
import AppModal from '@/components/AppModal';
import {
  useWorkflowBatchRecovery,
  useWorkflowDefinitionDetail,
  useWorkflowMonitorDefinitionOptions,
} from '@/hooks/queries/workflow-monitor';

interface Props {
  visible: boolean;
  onClose: () => void;
}

/**
 * 批量推进卡死实例：选流程定义 + 卡死节点（+ 卡死时长下限），逐个跳过该节点的活动 Token 并推进。
 * 自包含：自行加载已发布流程与所选流程的节点列表，无需父组件透传。
 */
export default function WorkflowBatchRecoveryModal({ visible, onClose }: Readonly<Props>) {
  const [definitionId, setDefinitionId] = useState<number | undefined>();
  const [nodeKey, setNodeKey] = useState<string | undefined>();
  const [olderThanMinutes, setOlderThanMinutes] = useState<number | undefined>();
  const [reason, setReason] = useState('');
  const previewMutation = useApiMutation(workflowInstanceOpsContract.batchSkipPreview);
  const [preview, setPreview] = useState<{ previewToken: string; total: number; tokenIds: number[] } | null>(null);
  const recoveryMutation = useWorkflowBatchRecovery();
  const definitionsQuery = useWorkflowMonitorDefinitionOptions(visible);
  const definitionQuery = useWorkflowDefinitionDetail(definitionId, visible && definitionId !== undefined);
  const definitions = definitionsQuery.data ?? [];
  const flow = definitionQuery.data?.flowData ?? null;
  const nodeOptions = (flow?.nodes ?? [])
    .filter((n) => n.data.type !== 'start' && n.data.type !== 'end')
    .map((n) => ({ label: `${n.data.label || n.data.key}（${n.data.key}）`, value: n.data.key }));

  useEffect(() => {
    if (!visible) return;
    setDefinitionId(undefined);
    setNodeKey(undefined);
    setOlderThanMinutes(undefined);
    setReason('');
  }, [visible]);

  const onPickDefinition = (id: number) => {
    setDefinitionId(id);
    setNodeKey(undefined);
  };

  const submit = async () => {
    if (!definitionId || !nodeKey) {
      Toast.warning('请选择流程定义与卡死节点');
      return;
    }
    if (reason.trim().length < 2) {
      Toast.warning('请填写恢复原因');
      return;
    }
    const result = await recoveryMutation.mutateAsync({
      body: {
        previewToken: preview!.previewToken,
        definitionId,
        nodeKey,
        ...(olderThanMinutes ? { olderThanMinutes } : {}),
        reason: reason.trim(),
      },
    });
    Toast.success(`已推进 ${result.success}/${result.total} 个实例`);
    onClose();
  };

  return (
    <AppModal
      title="批量推进卡死实例"
      visible={visible}
      onCancel={onClose}
      onOk={() => void submit()}
      okText="确认推进"
      okButtonProps={{ loading: recoveryMutation.isPending, disabled: !preview || reason.trim().length < 2 }}
      width={560}
      closeOnEsc
    >
      <Space vertical align="start" style={{ width: '100%' }} spacing={12}>
        <Button
          loading={previewMutation.isPending}
          disabled={!definitionId || !nodeKey || reason.trim().length < 2}
          onClick={async () => {
            setPreview(
              await previewMutation.mutateAsync({
                body: { definitionId: definitionId!, nodeKey: nodeKey!, olderThanMinutes, reason },
              }),
            );
          }}
        >
          预检影响范围
        </Button>
        {preview && (
          <Typography.Text>
            匹配 {preview.total} 个 Token：{preview.tokenIds.join('、')}
          </Typography.Text>
        )}
        <Typography.Text type="tertiary" size="small">
          找出所选流程下停在指定节点的全部运行中实例，逐个跳过该节点并推进流程。用于节点配置错误 /
          外部派发失败导致的集体卡死恢复，单个失败不影响其它。
        </Typography.Text>
        <Form.Slot
          labelPosition="left"
          label={{ text: '流程定义', width: 168, required: true }}
          style={{ width: '100%', paddingBlock: 0 }}
        >
          <Select
            aria-label="流程定义"
            style={{ width: '100%' }}
            placeholder="选择流程定义"
            value={definitionId}
            filter
            optionList={definitions.map((d) => ({ label: d.name, value: d.id }))}
            onChange={(v) => onPickDefinition(Number(v))}
          />
        </Form.Slot>
        <Form.Slot
          labelPosition="left"
          label={{ text: '卡死节点', width: 168, required: true }}
          style={{ width: '100%', paddingBlock: 0 }}
        >
          <Select
            aria-label="卡死节点"
            style={{ width: '100%' }}
            placeholder={definitionId ? '选择卡死节点' : '请先选择流程'}
            value={nodeKey}
            filter
            disabled={!definitionId}
            optionList={nodeOptions}
            onChange={(v) => setNodeKey(String(v))}
          />
        </Form.Slot>
        <Form.Slot
          labelPosition="left"
          label={{ text: '卡死时长下限（分钟）', width: 168 }}
          style={{ width: '100%', paddingBlock: 0 }}
        >
          <InputNumber
            aria-label="卡死时长下限（分钟）"
            style={{ width: '100%' }}
            min={0}
            placeholder="仅推进卡死超过该时长的实例；留空则不限"
            value={olderThanMinutes}
            onChange={(v) => setOlderThanMinutes(typeof v === 'number' ? v : undefined)}
          />
        </Form.Slot>
        <Form.Slot
          labelPosition="left"
          label={{ text: '恢复原因', width: 168, required: true }}
          style={{ width: '100%', paddingBlock: 0 }}
        >
          <Input
            aria-label="恢复原因"
            value={reason}
            onChange={setReason}
            maxLength={256}
            showClear
            placeholder="批量强制干预须留痕，记录到审计与任务备注"
          />
        </Form.Slot>
      </Space>
    </AppModal>
  );
}
