/** 仿真表单 mock 数据生成（原 WorkflowSimulationDrawer.tsx 内嵌）。 */
import { formatDateForApi } from '@/utils/date';
import { type WorkflowFormField, initializeWorkflowFormValues } from '@zenith/shared/workflow';

export interface UserOption {
  id: number;
  nickname: string;
}

export function visitFormFields(fields: WorkflowFormField[], visitor: (field: WorkflowFormField) => void): void {
  for (const field of fields) {
    visitor(field);
    if (field.children && field.type !== 'detail') visitFormFields(field.children, visitor);
    if (field.columns) field.columns.forEach((col) => visitFormFields(col.fields, visitor));
    if (field.panes) field.panes.forEach((pane) => visitFormFields(pane.fields, visitor));
  }
}

export function defaultFormDataFromFields(fields: WorkflowFormField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  visitFormFields(fields, (field) => {
    if (field.defaultValue !== undefined) out[field.key] = field.defaultValue;
  });
  return initializeWorkflowFormValues(fields, out);
}

export function firstOption(field: WorkflowFormField): string | undefined {
  return field.optionItems?.find((item) => !item.disabled)?.value ?? field.options?.[0];
}

export function mockValueForField(field: WorkflowFormField, users: UserOption[]): unknown {
  if (field.type === 'formula' || field.formula?.trim() || field.daysFromKey) return undefined;
  if (field.defaultValue !== undefined) return field.defaultValue;
  const option = firstOption(field) ?? '选项A';
  const firstUserId = users[0]?.id ?? 1;
  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'autoComplete':
    case 'richtext':
      return `测试${field.label}`;
    case 'phone':
      return '13800138000';
    case 'email':
      return 'test@example.com';
    case 'url':
      return 'https://example.com';
    case 'idCard':
      return '110101199001011234';
    case 'password':
    case 'pinCode':
      return '123456';
    case 'number':
    case 'amount':
    case 'slider':
    case 'rate':
      return field.min ?? 100;
    case 'date':
      return formatDateForApi(new Date());
    case 'dateRange':
      return [formatDateForApi(new Date()), formatDateForApi(new Date())];
    case 'time':
      return '09:00';
    case 'select':
    case 'radio':
    case 'dictSelect':
      return option;
    case 'multiSelect':
    case 'checkbox':
    case 'tags':
      return [option];
    case 'switch':
      return true;
    case 'colorPicker':
      return '#1677ff';
    case 'userSelect':
      return field.multiple ? [firstUserId] : firstUserId;
    case 'deptSelect':
      return field.multiple ? [1] : 1;
    case 'detail': {
      const row: Record<string, unknown> = {};
      for (const child of field.children ?? []) {
        const value = mockValueForField(child, users);
        if (value !== undefined) row[child.key] = value;
      }
      return Object.keys(row).length > 0 ? [row] : [];
    }
    case 'attachment':
    case 'image':
      return [{ name: '测试附件.pdf', url: 'https://example.com/mock.pdf', size: 1024 }];
    case 'signature':
      // 签名不能由仿真器代签；测试人须自行提供，不能制造可落库的签署凭证。
      return undefined;
    case 'relation':
      return null;
    case 'serialNumber':
    case 'description':
    case 'row':
    case 'divider':
    case 'group':
    case 'tabs':
    case 'steps':
      return undefined;
    default:
      return undefined;
  }
}

export function generateMockFormData(fields: WorkflowFormField[], users: UserOption[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  visitFormFields(fields, (field) => {
    const value = mockValueForField(field, users);
    if (value !== undefined) out[field.key] = value;
  });
  return initializeWorkflowFormValues(fields, out);
}
