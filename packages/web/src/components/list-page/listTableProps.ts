/**
 * 兼容再导出：实现已下沉到 `@/utils/list-table-props` 叶子模块。
 * 原因：hooks/useListPage（app-shared chunk）经桶文件依赖本目录、而本目录组件又依赖 hooks，
 * 形成跨 chunk 环（TDZ 风险，见 scripts/check-chunk-cycles.mjs）。叶子模块无运行时依赖，
 * 与 hooks 同 chunk 后环被断开；本文件仅保持既有 `@/components/list-page` 桶导出面不变。
 */
export { listTableProps } from '@/utils/list-table-props';
export type { ListQueryLike, ListTablePropsOptions } from '@/utils/list-table-props';
