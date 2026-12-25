# 后端测试

Server 测试采用领域验证、跨域测试组和完整应用验证三种范围。`src/app-core.ts` 提供公共中间件、门禁、
错误处理和路由装配；生产入口 `src/app.ts` 装配全部领域，领域测试通过独立 loader 传入所需路由。
每个领域 App 持有自己的 OpenAPI 缓存，生产入口与预热线程使用生产缓存。

开发硬约束以 [Zenith Skill · 后端测试](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/constraints.md#后端测试)
为准；具体执行顺序见 [测试工作流](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/testing.md)。

## 命令

在仓库根目录执行：

```bash
pnpm run test:server                             # 选择器守卫 + 全量 Server Vitest
pnpm run test:server:domain identity            # 本领域用例 + 相关跨域组 + 领域契约
pnpm run test:server:domain identity workflow   # 多领域，测试文件去重
pnpm run test:server:domain --group payment-member
pnpm run test:server:domain --contract-only identity
pnpm run test:server:affected --base <commit> --dry-run
pnpm run test:server:affected --base <commit>
pnpm run test:server:graph                        # 选择器、文件收集与分片守卫
```

开发中先用 `test:domain` 运行负责的领域，再用 `test:affected --base <commit> --dry-run` 核对反向依赖和全局守卫。需要逐文件审查时加 `--json`。通过 `--plan-out <path>` 保存计划后，可用 `pnpm run test:server:affected --plan <path>` 执行同一份计划。相对路径从仓库根目录解析，`--full` 强制执行完整验证。

Windows PowerShell 可直接执行上述 `pnpm` 命令。

## 测试范围

| 范围 | 执行内容 | 入口 |
| --- | --- | --- |
| 领域 | 所选域的 route、service、登记的 lib 用例及相关跨域组；每域一个契约项目 | `test:server:domain` |
| 跨域组 | 清单中引用的具体边界 / 集成用例，重叠文件只执行一次 | `--group <name>` |
| 受影响范围 | 直接域、文件级反向依赖命中的测试、相关跨域组、结构守卫及领域契约 | `test:server:affected` |
| 完整应用 | Server 全部普通测试、完整路由快照和运行时门禁；不重复执行领域契约项目 | `test:server` |

领域契约检查挂载域、JSON 操作声明、逐端点无凭证行为、权限 / 平台 / 审计 / License 门禁、错误响应、
部分更新默认值、参数路由遮蔽、404 包络和领域路径快照。完整应用还验证全部领域的组合、公开端点规模、
全局错误与认证协议、CSRF、完整路径快照和授权功能覆盖。

跨域组可以包含使用替身的边界测试，也可以引用显式启用的数据库集成测试。它是测试选择单位，
并不代表每个用例都连接了真实服务。运行结果需要同时说明用例的替身和基础设施开关。

## 领域清单与依赖图

`packages/server/src/domain-manifest.json` 是测试归属和组定义的入口：

| 字段 | 用途 |
| --- | --- |
| `domains.<name>.paths` | Server 文件归属，包括 routes、services 和登记的领域 lib |
| `domains.<name>.shared` | Shared 子目录归属，允许 `biz` 对应 `biz-demo` 等不同命名 |
| `domains.<name>.contracts` | 可选；路由组合使用的 Shared 契约模块，省略时使用 `shared` |
| `domains.<name>.dependsOn` | 允许的跨域生产依赖；新增依赖边须显式登记并审查 |
| `integrationGroups` | 涉及的领域以及实际测试文件 |
| `structuralTests` | 增量验证必须执行的租户、权限等结构守卫 |
| `fullAppTests` | 完整 App 验证文件 |

`scripts/test-graph.mjs` 用 Oxc parser AST 读取 import、export、类型导入、字面量动态导入和 mock 依赖，
生成 Server、Shared、Analytics SDK 的文件图。选择器沿反向边追踪实际使用者，保留聚合模块的依赖关系。
`test:graph` 将实际跨域生产依赖与 `dependsOn` 对账，未声明的新增边会使门禁失败；循环依赖仍完整参与影响闭包。
源码文件夹和清单不匹配时，选择器不会假定它没有影响。

增量选择包括基准提交到 HEAD 的提交差异、暂存区、工作区和未跟踪文件，重命名的两端都参与计算。
根依赖文件、共享基础设施、未分类文件、删除后缺失的节点、无法取得的 Git 比较和超过四分之三测试库存的闭包
均触发完整验证。只有 Web / Docs 等非 Server 依赖改动时，Server 测试阶段可以跳过。

## 新增用例

1. 确认要验证的是纯逻辑、Service、路由协议、跨域交接还是完整应用装配。
2. 在对应模块旁创建 `*.test.ts`。已有领域和 lib 路径由清单自动收集；新的领域、lib 分组或跨域用例补充清单。
3. 复用现有上下文和基础设施 fixture，给出有意义的正常、拒绝和失败结果；涉及状态流转时覆盖重复操作与并发边界。
4. 路由单测只装配被测 router。领域契约使用 `buildDomainContractApp()`，在加载 App 前调用 `mockServerInfra()`，使领域验证复用生产中间件。全应用门禁由完整 App 用例覆盖。
5. 执行领域命令，并用 affected dry-run 核对完整变更所需的验证范围。

真实数据库用例保留显式环境开关与隔离数据，默认跳过的用例不计入已验证的数据库行为。完整领域契约不替代
真实 Service 的事务、租户隔离和并发测试。

双租户回归使用已迁移的本地隔离数据库 `zenith_tenant_review`。设置 `TENANT_ISOLATION_TEST_DATABASE_URL` 后执行 `pnpm run test:server:domain --group tenant-isolation`。测试使用真实 PostgreSQL 和内存 Redis 替身，覆盖同租户操作、跨租户拒绝与平台授权。

数据库 RLS 与文件链接隔离回归使用已迁移的本地隔离库：设置 `RLS_TEST_DATABASE_URL`（`zenith_app` 连接）后运行 `src/db/rls-isolation.integration.test.ts` 和 `src/services/files/file-link-tenant-isolation.integration.test.ts`，分别校验全部租户表 `ENABLE + FORCE RLS`、继承只读策略、子表与根配置表引用触发器及分区策略，以及文件下载、预览、业务附件和导出下载链接在匿名、跨租户场景下的拒绝行为；预期表集合、策略和触发器清单由 `rls-table-classification.json` 与整条迁移链动态推导，不写死数量。静态门禁由 `src/db/rls-baseline.test.ts`、`src/db/migration-baseline.test.ts` 与 `src/db/tenant-table-audit.test.ts` 覆盖 Drizzle schema 元数据（`enableRLS` / 独立 `PgPolicy` 实例）、整条迁移链的 `ENABLE` / `FORCE` / 策略状态、`rls-table-classification.json` 与 `tenant-table-audit.json` 分类清单；`pnpm --filter @zenith/server run db:generate` 会为本次新增租户表自动补 `FORCE ROW LEVEL SECURITY`，`db:migrate` 在迁移后再次校验全部租户表 RLS/FORCE/`tenant_isolation`。修改 schema / 分类后执行 `pnpm --filter @zenith/server run db:generate` 应无 schema 漂移。平台级全局表写门禁由 `packages/shared/src/contract-rls-gates.test.ts` 覆盖。

### 路由快照

领域路径库存位于 `src/__snapshots__/domains/`，完整应用库存位于 `src/__snapshots__/app.contract.test.ts.snap`。
有意增加或删除端点时更新并审查相应快照：

```bash
pnpm run test:server:domain --contract-only identity --update
```

更新完整快照可在 `packages/server` 执行 `pnpm exec vitest run src/app.contract.test.ts --update`。
快照变更必须与端点变更一致；认证、权限、审计、租户或协议失败需要修复行为。

## CI

PR 使用目标分支的基准 SHA 生成受影响计划。`master` push、手动执行和每日 UTC 19:00 的工作流使用完整计划。
计划阶段运行 `test:graph`，随后最多六个 Server 分片并行执行（按历史耗时权重均衡，`scripts/test-weights.json`）。每个普通测试文件和每个领域契约项目
只分配给一个分片。完整计划包含完整 App 门禁，避免重复装配全部领域契约。

`Server tests (affected / full)` 汇总门禁要求计划与全部所需分片成功；无 Server 影响时允许跳过分片。
CI 并行执行 lint、Shared / Web 测试和生产构建与 bundle 守卫，汇总门禁 `Lint / Test / Build` 要求这些检查全部通过。文档与 Demo 构建由 Pages 工作流执行。 [项目维护](../guide/contributing.md)

## 基准采集

```bash
pnpm run test:server:benchmark --label candidate --suite full,identity,workflow,payment --out output/server-tests
pnpm run test:server:benchmark --label repeated --suite identity --repeat 3 --out output/server-tests
pnpm run test:server:benchmark --label feedback --suite domain-identity,domain-workflow,domain-payment --out output/server-tests
```

`identity` 等基础 profile 只收集原域的 route / service 文件，适合比较同一用例集合；
`domain-identity` 等领域 profile 使用当前领域命令的完整范围，包含登记的 lib、跨域组和领域契约。

对比固定版本时，`--server-root <directory> --source-ref <commit>` 指定不可变的 Server 源码副本。
被测版本和候选版本需要相同 Node、依赖锁文件、测试参数及 Shared/SDK 版本。
脚本固定最多 8 个 fork、文件隔离和关闭磁盘模块缓存，不加载本地 `.env`；PDF 用例固定使用源码中的完整字体并记录指纹。

每次采集保留日志、Vitest JSON、资源采样和汇总 JSON，包括文件清单、通过 / 失败 / 跳过数量、源码标识和锁文件指纹。
资源指标为已采样的协调进程与测试进程 CPU 累加，以及其中最大的单进程峰值 RSS；它不是整机内存峰值，
也不包含所有可能启动的外部子进程。可选基础设施的验证结果另行记录。

先比较范围和正确性，再比较耗时。相同用例集用于判断执行开销；affected 与全量的比较用于说明反馈范围的缩小。
重复样本报告中位数与范围，并说明缓存和机器负载；基准运行期间不并行执行 lint、build 或其它重型测试。

服务端启动基准使用 `packages/server/scripts/benchmark-performance-startup.mjs`：默认自动选择空闲的 API / worker 端口，也可用 `--port` 指定 API 端口（worker 使用相邻端口），并需要独立的 `zenith_perf_*` 数据库（`--prepare` 执行迁移）。
