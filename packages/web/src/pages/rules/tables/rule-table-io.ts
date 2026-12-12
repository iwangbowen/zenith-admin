/** 决策表导入/导出类型与文件 IO 助手（原 RuleTablesPage.tsx 内嵌）。 */
import { csvCell } from '@zenith/shared/core';
import { type RuleDecisionTable, type RuleHitPolicy, type RuleDecisionTableSettings } from '@zenith/shared/rules';

/** 导出的决策表定义文件结构（含可选用例） */
export interface DecisionTableExport {
  key: string;
  name: string;
  description?: string | null;
  hitPolicy: RuleHitPolicy;
  settings?: RuleDecisionTableSettings;
  inputs: RuleDecisionTable['inputs'];
  outputs: RuleDecisionTable['outputs'];
  rules: RuleDecisionTable['rules'];
  cases?: Array<{ name: string; input: Record<string, unknown>; expected: Record<string, unknown> }>;
}

export interface DecisionTableFormValues {
  key?: string;
  name?: string;
  description?: string | null;
  hitPolicy?: RuleHitPolicy;
  collectAggregate?: RuleDecisionTableSettings['collectAggregate'];
  fallbackToDefaults?: boolean;
}

export function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function pickJsonFile(onLoad: (text: string) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => onLoad(String(reader.result ?? ''));
    reader.readAsText(file);
  };
  input.click();
}

export const csvEscape = csvCell;
