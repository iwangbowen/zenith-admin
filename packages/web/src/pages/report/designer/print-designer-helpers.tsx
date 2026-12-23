/* oxlint-disable react/only-export-components -- 类型/常量/助手与 Field 组件同文件（无缓存副作用） */
import type { ReactNode } from 'react';
import { InputNumber, Space, Typography } from '@douyinfe/semi-ui';
import type { createUniver, IWorkbookData } from '@univerjs/presets';
import {
  REPORT_FIELD_TYPE_OPTIONS,
  type ReportDataset,
  type ReportDatasetParam,
  type ReportPrintDatasetBinding,
  type ReportPrintPageConfig,
  type ReportPrintSheet,
} from '@zenith/shared/report';

/** 打印设计器的类型、页面配置常量与参数归一化助手（原 PrintDesignerPage.tsx 内嵌）。 */
export type UniverBundle = ReturnType<typeof createUniver>;
export type PanelKey = 'fields' | 'params' | 'bindings' | 'blocks' | 'page';
export type EditableWorkbookSnapshot = IWorkbookData & {
  custom?: { printDatasetBindings?: ReportPrintDatasetBinding[] };
};
export type EditableSheetSnapshot = {
  custom?: {
    printPageConfig?: ReportPrintPageConfig;
    printDatasetKey?: string;
    printRepeatBlocks?: ReportPrintSheet['repeatBlocks'];
  };
};

export const PARAM_TYPE_OPTIONS = REPORT_FIELD_TYPE_OPTIONS;
export const PAPER_OPTIONS = [
  { value: 'A4', label: 'A4' },
  { value: 'A3', label: 'A3' },
  { value: 'A5', label: 'A5' },
  { value: 'Letter', label: 'Letter' },
];
export const DEFAULT_MARGIN = { top: 12, right: 12, bottom: 12, left: 12 };
export const DEFAULT_PAGE_CONFIG: ReportPrintPageConfig = {
  paper: 'A4',
  orientation: 'portrait',
  margin: DEFAULT_MARGIN,
  detailDirection: 'vertical',
  calculateRowsPerPage: true,
};
export const EMPTY_DATASETS: ReportDataset[] = [];
export const AGGREGATIONS = ['SUM', 'COUNT', 'AVG', 'MAX', 'MIN'] as const;
export const CROSSTAB_AGGREGATE_OPTIONS = AGGREGATIONS.map((value) => ({ value: value.toLowerCase(), label: value }));

export function parseDefaultValue(param: ReportDatasetParam): ReportDatasetParam['defaultValue'] {
  if (param.defaultValue === '' || param.defaultValue === undefined) return undefined;
  if (param.type === 'number') {
    const num = Number(param.defaultValue);
    return Number.isFinite(num) ? num : undefined;
  }
  if (param.type === 'boolean') return param.defaultValue === true || param.defaultValue === 'true';
  return param.defaultValue;
}

export function normalizeParams(params: ReportDatasetParam[]) {
  return params
    .map((param) => ({
      ...param,
      name: param.name.trim(),
      label: param.label.trim() || param.name.trim(),
      defaultValue: parseDefaultValue(param),
    }))
    .filter((param) => param.name || param.label);
}

export function normalizePageConfig(config?: ReportPrintPageConfig): ReportPrintPageConfig {
  return {
    ...DEFAULT_PAGE_CONFIG,
    ...(config ?? {}),
    margin: { ...DEFAULT_MARGIN, ...(config?.margin ?? {}) },
  };
}

export function Field({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 12, color: 'var(--semi-color-text-2)', marginBottom: 4 }}>{label}</div>
      {children}
    </div>
  );
}

export function RangeInputs({
  label,
  range,
  onChange,
}: Readonly<{
  label: string;
  range: { start: number; end: number } | null | undefined;
  onChange: (range: { start: number; end: number } | null) => void;
}>) {
  return (
    <Field label={label}>
      <Space wrap>
        <InputNumber
          prefix="起"
          min={0}
          value={range?.start}
          placeholder="模板行"
          style={{ width: 150 }}
          onChange={(value) =>
            onChange(value == null ? null : { start: Number(value), end: range?.end ?? Number(value) })
          }
        />
        <InputNumber
          prefix="止"
          min={range?.start ?? 0}
          value={range?.end}
          placeholder="模板行"
          style={{ width: 150 }}
          onChange={(value) =>
            onChange(value == null ? null : { start: range?.start ?? Number(value), end: Number(value) })
          }
        />
      </Space>
      <Typography.Text type="tertiary" size="small">
        模板行号按 0 开始。
      </Typography.Text>
    </Field>
  );
}
