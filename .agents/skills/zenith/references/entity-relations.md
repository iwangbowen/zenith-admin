# 跨对象关联视图

当需求包含“关联信息”“对象上下文”“从一个业务对象打开另一个对象”“反查来源”“详情页时间线”或“关联分组状态提示”时，先读取本参考；产品边界和已验收范围见 [跨对象关联视图](../../../../docs/guide/entity-relations.md)，验收矩阵见 [跨对象关联视图验收记录](../../../../docs/guide/entity-relations-qa.md)。

## 统一边界

- `packages/shared/src/platform/contracts/entity-relations.ts` 是关联查询契约的唯一真相；实体类型、对象引用、关系分组、分页响应和摘要状态都从这里派生。
- `packages/server/src/services/platform/relations/` 负责目录、锚点批量解析、公共审计 / 人工关联、运行预算和游标签名。领域实现自己的 Provider、权限和数据范围，`bootstrap/entity-relations.ts` 声明类型和惰性加载入口。关系 Provider 不得把未经授权的目标数量或摘要泄露给客户端。
- `packages/web/src/components/entity-relations/` 负责通用关联上下文和分组展示；业务详情容器内优先直接嵌入 `EntityContextView`，避免“详情 SideSheet → 关联按钮 → 第二个关联 SideSheet”的层级不一致。
- 目标对象必须通过自身详情契约再次鉴权。关系摘要只用于提示是否有内容，不替代目标详情权限。

## 新增关系的落地顺序

1. 在 Shared 的实体目录登记 source / target 类型和能力；需要跨模块搜索或详情跳转时，同时登记安全的 `entityDetailRoute`。
2. 在 Server 增加 `EntityAnchorResolver` 和 `RelationProvider`。Provider 必须声明 `sourceType`、关系 key、目标类型、权限和适用条件；`list()` 使用与锚点相同的租户、数据范围和目标权限约束。
3. 常见关系通过 `summaryQuery()` 返回带完整可见性谓词的 EXISTS SQL，需异步权限准备时用 `prepareSummaryQuery()`；注册表批量执行并用 savepoint 隔离失败，不在同一事务连接上伪并行。多态授权关系可用 `exists()` / `summarize()` 或有界 `list(limit=1)`。摘要只能返回四态；`attention` 必须检查整个可见集合，不能只检查最新记录。
4. 对写入关系、解除关系和会影响关系结果的业务 mutation，调用 `invalidateEntityRelations()` 或域内具名失效 helper；不能只刷新当前列表。
5. Web 列表使用 `entityRelationColumn()`；详情页使用 `EntityContextView` 直接展示关联分组和时间线。只有没有标准详情容器的场景才使用 `EntityRelationButton` 打开上下文抽屉。
6. 关系项点击经 `EntityNavigationContext` 和 `entityDetailRoute()` 进入精确详情，复用会话内导航栈恢复来源对象、关联页签、展开组与滚动；标准列表筛选/分页由 `useListSearch` 注册快照。不要把返回依赖放在会被 query 消费清空的 Router state 上。带 Tab 的详情用 `useListDeepLink` 一次消费详情参数和目标页签。
7. Demo 模式同步 MSW 的关系分组、关系项和 `summaryState`；Mock 不得用未经权限过滤的全量数据伪造摘要。

## 筛选、处理与关注

- Provider 在 `descriptor.filters` 声明实际支持的字段，用 `relationFilterWhere` 把过滤下推到权限 SQL 的 LIMIT 之前；多态关系按有界扫描继续分页。游标认证范围必须包含规范化筛选；返回被跳过目标的继续位置时保留加密，不能以可读编码暴露隐藏对象标识。不能用筛选结果清空原始分组状态，也不能将仍有继续游标的空页视为没有数据。
- 分组筛选复用 `useListSearch`，以对象与分组隔离 query key，保留导航返回时的草稿和已提交条件。通过 `api()` 传递查询布尔值，序列化交给契约请求层。
- `item.action` 只提供经权限和状态判定的业务处理导航。列表与详情复用原模块动作，不能在关联模块新建审批、退款或重试写接口；只读模拟登录不显示处理动作。
- 详情路由维护在 Shared 的 `entity-detail-routes.ts`，Web 与通知共用；新增业务附件必须区分托管文件 UUID 与网盘节点 ID，并在内容下载时再次授权。
- 人工关联类型与正反语义由 `manual-relations.ts` 定义，解除必须保留类型和方向；不要把人工说明变成自动业务关系的事实来源。
- 对象关注按[对象关注与业务变化提醒](../../../../docs/guide/entity-watches.md)接入：可靠事件同业务事务提交，发送前重新验证当前权限及关注状态，并以当前授权对象重新渲染全部通知内容。没有真实事件或精确详情入口时不开放关注。

## 分组摘要和交互

折叠分组标题只显示状态图标，不显示数量或状态文字。状态通过颜色、Tooltip 和 `aria-label` 表达：有记录、暂无记录、需处理、暂不可用分别对应四种摘要状态；不能只依赖颜色传达含义。

分组内容按需加载。刷新使用右上角浮动图标，不能占一行，也不能触发折叠切换；刷新时保留已有列表和布局，只让图标进入 loading。首次加载没有旧数据时可以显示局部加载态，重新获取已有数据时不得插入或移除内容节点。

关系来源使用 `EntityRelationItem.origin` 的受控摘要：`kind` 表示直接关联、业务推导、流程 / 事件触发或操作活动；`explanation` 复用 Shared 的公开关系依据，`eventType` 只传安全事件标识，不传事件 payload。`occurredAt` 是记录时间；只有真正保存关系建立时间时填写 `origin.relatedAt`。前端不得把记录创建时间当成关系建立时间。

后台已有业务推送经轻量 `entity-relation-cache` 合并刷新；新接入事件必须来自真实 `WsMessage` 契约。关系运行时和导航 UI 按需加载，后台壳层只导入轻量会话状态及失效入口，避免拖入关系契约和文件预览依赖。

## 验收要求

- Shared 契约测试覆盖实体引用、摘要状态和默认兼容值；Server 测试覆盖 Provider 的授权、租户隔离、空结果、有结果、异常 / 超时降级和不暴露数量。
- Web 测试覆盖折叠标题状态图标、Tooltip / 无障碍标签、懒加载、刷新不改变内容位置、关联项下钻和缓存失效。
- 浏览器至少验证一个有数据分组、一个空分组、一个异常分组、一个详情深链和一次刷新；确认标准详情页不会再打开多余的关联 SideSheet。
- 按项目完成标准运行 build、lint、相关测试和启动冒烟；包体预算失败时记录实际基线，不能为了关系功能直接提高预算阈值。
