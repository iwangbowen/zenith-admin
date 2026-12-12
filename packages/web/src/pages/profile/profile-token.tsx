/* eslint-disable react-refresh/only-export-components -- Token 字段组件与纯助手同文件（无缓存副作用） */
import { Form, useFormState } from '@douyinfe/semi-ui';
import { formatDateTime } from '@/utils/date';

/** API Token 创建表单的有效期字段（原 ProfilePage.tsx 内嵌）。 */
export type TokenExpiresPreset = '7d' | '30d' | '90d' | '180d' | '365d' | 'never' | 'custom';

export interface TokenFormValues {
  name: string;
  expiresPreset: TokenExpiresPreset;
  expiresAt?: Date | string | null;
}

const TOKEN_EXPIRES_PRESET_DAYS: Partial<Record<TokenExpiresPreset, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
};

const TOKEN_EXPIRES_PRESET_OPTIONS: Array<{ value: TokenExpiresPreset; label: string }> = [
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: '90d', label: '90 天' },
  { value: '180d', label: '180 天' },
  { value: '365d', label: '1 年' },
  { value: 'never', label: '永不过期' },
  { value: 'custom', label: '自定义' },
];

export const FULL_WIDTH_STYLE = { width: '100%' } as const;
export const TOKEN_NAME_RULES = [{ required: true, message: '请填写 Token 名称' }];
const TOKEN_EXPIRES_AT_RULES = [{ required: true, message: '请选择过期时间' }];

export function computeTokenExpiresAt(preset: TokenExpiresPreset, now = new Date()): Date | null {
  const days = TOKEN_EXPIRES_PRESET_DAYS[preset];
  if (!days) return null;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

function isBeforeToday(date?: Date): boolean {
  if (!date) return false;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return date < startOfToday;
}

export function TokenExpiresFields({ openedAt }: Readonly<{ openedAt: Date }>) {
  const { values } = useFormState<TokenFormValues>();
  const preset: TokenExpiresPreset = values?.expiresPreset ?? '30d';
  const presetExpiresAt = computeTokenExpiresAt(preset, openedAt);
  const presetHint = presetExpiresAt
    ? `将于 ${formatDateTime(presetExpiresAt)} 过期`
    : preset === 'never'
      ? '永久有效，请妥善保管并定期轮换'
      : undefined;

  return (
    <>
      <Form.Select
        field="expiresPreset"
        label="有效期"
        initValue="30d"
        optionList={TOKEN_EXPIRES_PRESET_OPTIONS}
        extraText={presetHint}
        style={FULL_WIDTH_STYLE}
      />
      {preset === 'custom' && (
        <Form.DatePicker
          field="expiresAt"
          label="过期时间"
          type="dateTime"
          position="right"
          placeholder="请选择过期时间"
          rules={TOKEN_EXPIRES_AT_RULES}
          style={FULL_WIDTH_STYLE}
          disabledDate={isBeforeToday}
        />
      )}
    </>
  );
}
