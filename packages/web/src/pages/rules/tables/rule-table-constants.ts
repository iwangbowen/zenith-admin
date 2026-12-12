/** 决策表共享常量（原 RuleTablesPage.tsx 内嵌）。 */

export const HIT_POLICIES = [
  { value: 'first', label: '首行命中' },
  { value: 'unique', label: '唯一命中' },
  { value: 'priority', label: '按优先级' },
  { value: 'collect', label: '收集全部' },
  { value: 'any', label: '任意命中' },
];
export const COLLECT_AGGREGATES = [
  { value: 'list', label: '列表（默认）' },
  { value: 'sum', label: '求和' },
  { value: 'min', label: '最小值' },
  { value: 'max', label: '最大值' },
  { value: 'count', label: '计数' },
  { value: 'distinct', label: '去重列表' },
];
