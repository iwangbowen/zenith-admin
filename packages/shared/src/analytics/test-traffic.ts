/**
 * 测试流量识别：接入方联调时在事件属性里带 `test: true`（兼容 `isTest` / `$test` / `traffic: 'test'`）。
 * 测试事件照常入库并出现在接入诊断页，但默认不进入分析报表。
 */
export function isAnalyticsTestEvent(properties: Record<string, unknown> | null | undefined): boolean {
  if (!properties) return false;
  return properties.test === true
    || properties.isTest === true
    || properties.$test === true
    || properties.traffic === 'test';
}
