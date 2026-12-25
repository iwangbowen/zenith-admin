/**
 * Redis key 内的租户作用域段。
 *
 * 约定放在业务分类段与全局唯一资源 ID 之后，例如：
 * - `{prefix}report:dataset:{datasetId}:t:{tenantId}:{version}:{hash}`
 * - `{prefix}report:matview:{datasetId}:t:{tenantId}:{version}`
 *
 * 这样既保留缓存管理按首段（`report`）分类、按资源 ID 前缀清理的能力，也让租户数据在 key 上
 * 带明确租户命名空间；没有租户归属的平台数据统一使用 `t:platform`。
 */
export function redisTenantScope(tenantId: number | null | undefined): string {
  return `t:${tenantId == null ? 'platform' : tenantId}`;
}
