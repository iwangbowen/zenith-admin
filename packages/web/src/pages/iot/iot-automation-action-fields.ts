import type { IotAutomationAction } from '@zenith/shared/iot';
import { jsonObjectToText, parseJsonObjectInput } from './iot-form-utils';

/** 表单值中的动作行（JSON 字段以文本形态编辑，提交时解析） */
export interface ActionFormRow {
  type: IotAutomationAction['type'];
  target?: 'self' | 'device' | 'group';
  targetDeviceId?: number | null;
  targetGroupId?: number | null;
  service?: string | null;
  paramsText?: string;
  desiredText?: string;
  userIds?: number[] | null;
  workflowDefinitionId?: number | null;
}

export function toActionRow(a: IotAutomationAction): ActionFormRow {
  return {
    type: a.type,
    target: a.target ?? 'self',
    targetDeviceId: a.targetDeviceId ?? null,
    targetGroupId: a.targetGroupId ?? null,
    service: a.service ?? null,
    paramsText: jsonObjectToText(a.params),
    desiredText: jsonObjectToText(a.desired),
    userIds: a.userIds ?? [],
    workflowDefinitionId: a.workflowDefinitionId ?? null,
  };
}

export function fromActionRow(row: ActionFormRow): IotAutomationAction {
  const base: IotAutomationAction = { type: row.type };
  if (row.type === 'command' || row.type === 'desired') {
    base.target = row.target ?? 'self';
    if (base.target === 'device') base.targetDeviceId = row.targetDeviceId ?? null;
    if (base.target === 'group') base.targetGroupId = row.targetGroupId ?? null;
  }
  if (row.type === 'command') {
    base.service = row.service ?? null;
    base.params =
      (parseJsonObjectInput({
        text: row.paramsText,
        label: '服务参数',
        empty: 'undefined',
        toast: false,
        errorMessage: '服务参数 需为 JSON 对象，如 {"power":"on"}',
      }) as Record<string, string | number | boolean> | undefined) ?? null;
  }
  if (row.type === 'desired') {
    const desired = parseJsonObjectInput({
      text: row.desiredText,
      label: '期望属性',
      empty: 'undefined',
      toast: false,
      errorMessage: '期望属性 需为 JSON 对象，如 {"power":"on"}',
    }) as Record<string, string | number | boolean> | undefined;
    if (!desired || Object.keys(desired).length === 0) throw new Error('期望属性不能为空');
    base.desired = desired;
  }
  if (row.type === 'notify') {
    if (!row.userIds || row.userIds.length === 0) throw new Error('通知动作需选择接收人');
    base.userIds = row.userIds;
  }
  if (row.type === 'workflow') {
    if (!row.workflowDefinitionId) throw new Error('工作流动作需选择流程定义');
    base.workflowDefinitionId = row.workflowDefinitionId;
  }
  return base;
}
