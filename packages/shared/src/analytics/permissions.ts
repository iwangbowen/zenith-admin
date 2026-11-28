import { definePermissions } from '../core/permissions';

/**
 * analytics 域权限码注册表：code → 权限标题 / 所属页面（菜单 name）。
 * 操作权限只存在于本注册表；契约操作 / 路由门禁 / 前端按钮以 `Permission` 类型引用。
 * `uiOnly` = 服务端没有任何接口检查该码（纯前端门控或待清理）。
 */
export const ANALYTICS_PERMISSIONS = definePermissions({
  'analytics:view': { label: '查询', menu: 'AnalyticsBehavior' },
  'analytics:data:view': { label: '查看数据管理', menu: 'AnalyticsData' },
  'analytics:data:detail': { label: '查看采集事件原始明细', menu: 'AnalyticsData' },
  'analytics:manage': { label: '管理分析数据与配置', menu: 'AnalyticsData' },
  'analytics:report:manage': { label: '管理自定义分析报表', menu: 'AnalyticsBehavior' },
  'analytics:clean': { label: '清除数据', menu: 'AnalyticsData' },
  'analytics:export': { label: '导出数据', menu: 'AnalyticsData' },
});
