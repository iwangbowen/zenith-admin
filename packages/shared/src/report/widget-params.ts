import type { ReportWidget, ReportFilter } from './contracts/dashboards';
import type { ReportDatasetParam } from './contracts/_common';
import type { ReportFieldType, ReportFilterType } from './types';

/**
 * 按组件的参数绑定，从看板筛选器当前值中取出该组件的取数参数。
 * 服务端看板取数与前端设计器 / 预览取数共用，保证同一份筛选值两侧算出的参数一致。
 */
export function computeWidgetParams(widget: ReportWidget, filterValues: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const binding of widget.paramBindings ?? []) {
    if (binding.filterId && binding.param) params[binding.param] = filterValues[binding.filterId];
  }
  return params;
}

/**
 * 筛选器值形状 ↔ 数据集标量参数的兼容矩阵：
 * daterange / numberRange / multiSelect 的值是数组，无法绑到单个标量参数
 * （历史上会被静默转成 null / "[object Object]" 导致空表无报错），在保存与取数两侧都拒绝该组合。
 * select / input 产出单值，四类标量参数都能由 resolveDatasetParams 严格归一
 * （数字选项 → string/number/date，true/false 选项 → boolean），不应被误判为不兼容。
 */
export function isParamBindingCompatible(filterType: ReportFilterType, paramType: ReportFieldType): boolean {
  switch (filterType) {
    case 'date':
      // 日期控件只产出日期字符串，不能作为数字/布尔参数的输入
      return paramType === 'string' || paramType === 'date';
    case 'select':
    case 'input':
      // 四类标量参数都能由筛选器单值严格归一；未来新增非标量字段类型时默认不兼容
      return paramType === 'string' || paramType === 'number' || paramType === 'date' || paramType === 'boolean';
    default:
      return false;
  }
}

/**
 * 校验组件参数绑定：筛选器须存在、参数须在数据集已声明的参数中、筛选器值形状须与参数类型兼容。
 * datasetParamsById 未包含某数据集时跳过该数据集的参数存在性检查（由调用方决定加载范围），
 * 但筛选器存在性与兼容矩阵始终校验。返回用户可读的错误信息列表。
 */
export function findIncompatibleWidgetParamBindings(
  widgets: readonly ReportWidget[],
  filters: readonly ReportFilter[],
  datasetParamsById: ReadonlyMap<number, readonly ReportDatasetParam[]>,
  metricParamsByMetricId?: ReadonlyMap<number, readonly ReportDatasetParam[]>,
): string[] {
  const filterById = new Map(filters.map((filter) => [filter.id, filter]));
  const issues: string[] = [];
  for (const widget of widgets) {
    const title = widget.title || widget.i;
    for (const binding of widget.paramBindings ?? []) {
      if (!binding.filterId || !binding.param) continue;
      const filter = filterById.get(binding.filterId);
      if (!filter) {
        issues.push(`组件「${title}」绑定的筛选器「${binding.filterId}」不存在`);
        continue;
      }
      const declared = widget.datasetId
        ? datasetParamsById.get(widget.datasetId)
        : widget.metricId
          ? metricParamsByMetricId?.get(widget.metricId)
          : undefined;
      if (!widget.datasetId && !widget.metricId) continue;
      if (!declared) continue;
      const param = declared.find((item) => item.name === binding.param);
      if (!param) {
        issues.push(`组件「${title}」绑定的参数「${binding.param}」未在${widget.metricId ? `指标 #${widget.metricId} 的数据集` : `数据集 #${widget.datasetId}`}中声明`);
        continue;
      }
      if (!isParamBindingCompatible(filter.type, param.type ?? 'string')) {
        const reason = filter.type === 'date'
          ? '日期筛选器只能绑定文本或日期类型的参数'
          : '区间/多选筛选器的值是数组，无法绑定单个标量参数';
        issues.push(
          `组件「${title}」的参数「${param.label || param.name}」不能绑定筛选器「${filter.label || filter.id}」：${reason}`,
        );
      }
    }
  }
  return issues;
}
