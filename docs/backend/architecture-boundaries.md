# 后端模块边界与验证

后端采用共享 PostgreSQL 的模块化单体。领域持有业务状态与规则，通用运行库提供执行机制，`bootstrap` 装配具体实现。跨域集成依赖领域公开接口。

## 边界规则

- 请求身份叶子模块只依赖上下文和类型，不访问数据库或权限 Service。
- 通用引擎依赖端口与注册表。导入、导出、监控、业务适配器和对象关系由 `bootstrap` 装配，依赖方向从装配入口指向领域和运行库。路由模块负责绑定 HTTP 契约。
- 公开入口按访问策略、查询、命令和监控拆分，避免把全部实现重新汇总进一个入口。
- 跨域命令显式传递事务，跨域只读模型声明访问范围。HTTP 契约以 Shared 为唯一来源，服务端协作接口仅公开业务所需的数据。
- 可靠作业在业务提交时验证当前执行权。队列唤醒与外部副作用在提交后处理。 [领域事件与持久化 Outbox](./domain-events.md)

## 装配入口

| 能力 | 职责 |
| --- | --- |
| 对象关系 | 领域定义锚点、Provider 和处理入口。`bootstrap/entity-relations.ts` 按实体类型登记加载入口，平台统一组织查询与分页。 [跨对象关联视图](../guide/entity-relations.md#对象与模块接入) |
| 业务审批 | 业务适配器在工作流事务内关联实例或回写状态。报表填报的批准结果与数据集同步任务同事务保存。 [业务模块接入工作流](../workflow/business-integration.md) · [数据填报](../report/fill.md#填报与审批) |
| 后台执行 | 迁移准备调度 schema、共享队列与默认调度。API 在投递目录可用后接入业务，Worker 在目录冻结并绑定必需处理器后报告就绪。 [进程角色](../guide/deployment.md#进程角色) |

## 验证

运行 `pnpm run test:server:graph` 校验领域依赖、文件归属与测试选择。共享上下文、启动装配或执行事务有改动时，运行全量 Server 测试。按改动范围检查 Shared、Server 类型、lint、构建和 Web 流程。涉及权限、事务或并发时，使用隔离 PostgreSQL 验证并记录用例的基础设施配置。 [后端测试](./testing.md)

对象关系回归覆盖锚点与目标授权、分页和人工关联。填报回归覆盖发起即完成、驳回重提、并发批准和数据集发布。调度回归使用 `pnpm run verify:split` 验证 API 先就绪和 Worker 领取任务。 [代码与产物检查](../guide/development.md#代码与产物检查)

## 度量

`packages/server/scripts/architecture-benchmark.mjs` 静态分析 Server、Shared 和 Analytics SDK，分别报告类型依赖、静态导入、动态导入、模块闭包与初始化循环。使用 `capture` 保存结果，使用 `compare` 比较同口径样本。涉及文件移动时，两条命令均传入同一份 `--moves` 映射。

```bash
node packages/server/scripts/architecture-benchmark.mjs capture --label local --moves docs/backend/perf/architecture-moves.json --out output/architecture-local.json
```

测试性能使用固定用例集合，核对用例清单、断言范围和通过、失败及跳过数量，再比较耗时、采样 CPU 和单进程峰值 RSS。接口延迟和启动耗时以对应的运行基准为准。 [基准采集](./testing.md#基准采集)
