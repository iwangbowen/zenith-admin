---
name: zenith
description: "Zenith Admin 项目专属开发辅助。Use when: 开发新模块、实现 CRUD、新增页面、配置菜单权限、增删改查、新建后台功能、新增管理功能、写命令幂等、幂等键、durable 命令、数据导出、导出中心、数据导入、导入中心、字段映射、导入预检、错误回导、异步任务、批量操作、任务进度、发通知、通知事件、消息提醒、订阅通知、发布新版本、db migration、seed data、MSW mock、修改现有模块、添加字段、系统设置、运行时设置、加开关、加配置项、新增设置模块。包含完整的 CRUD 代码生成流程（Step 0-11）、导入与导出中心接入、异步任务接入、通知中心接入、运行时设置接入、模块修改流程与版本发布流程。"
argument-hint: "部门管理 CRUD | 公告管理（含 MSW Mock）| 发布 v1.2.0 | 给用户表加字段"
user-invocable: true
---

# Zenith Admin 开发辅助 Skill

Zenith Admin 是基于 **Hono + React + Drizzle ORM** 的全栈后台管理系统，pnpm monorepo 结构
（`packages/server` + `packages/web` + `packages/shared`）。
前后端与 Mock 的 API 契约（路径、入参、响应形状）统一定义在 `packages/shared/src/{业务域}/contracts/`，
服务端路由、前端 hooks、MSW handler 与 OpenAPI 文档都由契约派生。

## 怎么用这个 skill

1. 按下表识别场景，进入对应入口；CRUD 开发按本文件 Step 0 → Step 11 走，每步只读该步指向的模板文件。
2. **动手改代码前先读硬约束**：后端与全局看 [constraints.md](./references/constraints.md)，
   前端看 [constraints-frontend.md](./references/constraints-frontend.md)；改完按同一份清单核对本次涉及的层。
3. 报错时看 [troubleshooting.md](./references/troubleshooting.md)（症状 → 定位 → 指回规范）。
   参考文件**按需读取**，不要预先全部加载。

| 场景 | 触发词 | 入口 |
| --- | --- | --- |
| CRUD 开发 | 实现 XXX CRUD、新增 XXX 模块、开发 XXX 功能、新增管理页面 | 本文件 Step 0 → Step 11 |
| 修改已有模块 | 给 XXX 加字段、修改 XXX 接口、XXX 添加关联、改枚举、删字段 | [module-modification.md](./references/module-modification.md)：各场景的步骤序列 |
| 多租户 / 数据库 RLS / 平台全局表 | 租户表、平台共享配置、RLS 策略、平台门禁、迁移基线 | [多租户指南](../../../docs/backend/multi-tenant.md) 与 [constraints.md](./references/constraints.md) |
| 后端测试 | 新增 test、领域契约、跨域回归、affected 测试、测试基准 | [testing.md](./references/testing.md)：测试归属、验证范围、领域快照和基准采集 |
| 领域事件 / 持久化 Outbox | 事件发布、消费者、Webhook 交接、失败重试、租约恢复 | [领域事件规范](../../../docs/backend/domain-events.md) |
| 写命令 / 幂等 / durable | 幂等键、防重复提交、durable 异步执行、命令状态、重试、Command Kernel | [idempotency.md](./references/idempotency.md) 与 [写命令与幂等](../../../docs/backend/idempotency.md) |
| 多选下拉展示 | Select / TreeSelect 多选、标签折叠、选择时换行 | [前端约束 → 表单与展示组件](./references/constraints-frontend.md#表单与展示组件) 与 [多选下拉展示](./references/crud-frontend.md#多选下拉展示) |
| 表头排序 | 列表排序、排序提示、`showSortTip` | [前端约束 → 搜索栏与表格](./references/constraints-frontend.md#搜索栏与表格) 与 [表头排序接线](../../../docs/frontend/data-fetching.md#表头排序) |
| 管理后台加载反馈 | 加载动画、首屏骨架、页签首载、后台刷新 | [前端约束 → 管理后台加载反馈](./references/constraints-frontend.md#管理后台加载反馈) |
| 前端路由 / URL 状态 | 动态菜单页、列表筛选 / 分页 / 排序、Tab / 选中项深链、页面缓存 | [前端约束 → 路由与 URL 状态](./references/constraints-frontend.md#路由与-url-状态)、[列表页模式](../../../docs/frontend/data-fetching.md#列表页模式) 与 [标签页与页面缓存](../../../docs/frontend/routing.md#标签页与页面缓存) |
| 跨对象关联视图 | 关联信息、对象详情关联、反查来源、关联分组、对象时间线、关系下钻 | [entity-relations.md](./references/entity-relations.md)：锚点、Provider、权限、摘要状态、详情下钻和验收 |
| 业务模块接入审批 | 业务系统主导流程、业务表单内查看流程、审批预览 / 轮次 | [业务模块接入工作流](../../../docs/workflow/business-integration.md)：业务契约、公共流程容器、seed 与 Demo 的接入规范 |
| 发送通知 / 新增通知事件 | 发通知、通知用户、订阅提醒、接入通知中心、加通知事件 | [notifications.md](./references/notifications.md)：事件注册、`notify()` 调用、渠道策略 |
| 异步任务 / 大批量作业 | 批量导入、大数据量处理、后台任务、任务进度、长耗时操作 | [async-tasks.md](./references/async-tasks.md)：任务中心接入与选型对照 |
| 数据导出 | 列表导出、导出中心、选列、脱敏、分卷、导出模板、定时导出 | [export-center.md](./references/export-center.md)：接入流程与验证；能力说明见[导出中心](../../../docs/backend/export-center.md) |
| 接口限流 | 限流规则、接口防滥用、观察模式、封禁、匹配诊断 | [rate-limit.md](./references/rate-limit.md)：接入与验证 |
| IP 访问控制 | IP 黑白名单、CIDR、访问诊断、自锁保护、误封恢复 | [ip-access.md](./references/ip-access.md)：接入与验证 |
| 维护模式 | 维护计划、恢复管理、业务通行、访问诊断、到期恢复 | [maintenance-mode.md](./references/maintenance-mode.md)：接入与验证 |
| 数据导入 | Excel/CSV 导入、预检、字段映射、重复策略、错误修正与任务重试 | [import-center.md](./references/import-center.md)：接入流程与验证；能力说明见[导入中心](../../../docs/backend/import-center.md) |
| 业务编号 / 流水号 | 单据编号、编号规则、业务编号接入、自动编号、统一取号 | [numbering.md](./references/numbering.md)：场景注册、规则绑定、事务取号、幂等、发布快照与验收 |
| 运行时设置 / 系统开关 | 加一个开关、可配置阈值、系统设置项、新增设置模块、读取系统设置 | [settings.md](./references/settings.md)：加字段 / 新模块 / 服务端读取 / 前端读取 / Mock |
| 发布新版本 | 发布 vX.Y.Z、准备发布、release X.Y.Z | [release.md](./references/release.md) |
| 报错排查 | 构建失败、迁移失败、类型不匹配、缓存不刷新、启动缓慢 | [troubleshooting.md](./references/troubleshooting.md) |
| 同域子路径部署 / 浏览器存储隔离 | 增加 `VITE_DEPLOYMENT_ID`、多个派生项目共用 Origin、PWA / storage 串数据 | [browser-storage-isolation.md](../../../docs/guide/browser-storage-isolation.md) 与 [constraints-frontend.md](./references/constraints-frontend.md) |

> 规则只在归属文件里写一遍：约束正文在两个 `constraints*.md`，代码写法与展开说明在对应主题文件。
> 需要引用时给指针，**不要把内容抄到第二处**。
> 实现涉及规则调整时，同步更新归属文件。规范只记录当前生效的规则。
> **占位符约定**（全库通用）：`xxx` = 小写（表名、API 路径、文件名）；`Xxx` = 大驼峰（TypeScript 类型、组件名）。

---

## ⛔ Step 0：信息收集（BLOCKING GATE，不得跳过）

读取 [crud-intake.md](./references/crud-intake.md)，只补齐用户尚未提供的信息。
使用当前环境可用的交互式提问能力，完成汇总确认后再进入 Step 1。

---

## 第一阶段：后端（Step 1-7）

按顺序执行，主链路模板见 [crud-backend.md](./references/crud-backend.md)；条件性能力（数据权限、多租户、审计 diff、
附件、导出、外呼 HTTP、重依赖懒加载）见 [backend-patterns.md](./references/backend-patterns.md)。

| Step | 任务 | 文件 |
| --- | --- | --- |
| 1 | 数据库 Schema | `packages/server/src/db/schema/{业务域}.ts`（从 `./pg-core` 导入 `pgTable`，自动装配 RLS；relations 写在 `db/schema/relations.ts`） |
| 2 | 生成并执行迁移 | `pnpm run db:generate && pnpm run db:migrate` |
| 3 | 共享 Zod 校验 Schema | `packages/shared/src/{业务域}/validation.ts`（枚举常量放同域 `constants.ts`） |
| 4 | 共享契约（实体 schema + 操作） | `packages/shared/src/{业务域}/contracts/xxxs.ts`（写操作声明 `command`，在 `contracts/index.ts` 登记） |
| 5 | Service 层 | `packages/server/src/services/{业务域}/xxx.service.ts` |
| 6 | 路由（同步 `defineContractRoute` / durable `defineDurableContractRoute` 或 `defineAutoDurableContractRoute`） | `packages/server/src/routes/{业务域}/xxx.ts` |
| 7 | 注册路由 | `packages/server/src/routes/{业务域}/index.ts`（挂载路径取 `xxxContract.basePath`；新增域需同步 `routes/index.ts`） |

> Step 7 完成后执行 `pnpm run dev:server` 冒烟验证，无编译错误再继续。
> 实现过程中按本次涉及的章节对照 [constraints.md](./references/constraints.md)，不要在入口文件复制约束正文。

## 第二阶段：前端（Step 8）

先读 [query-cache.md](./references/query-cache.md) 定下失效策略，再按 [crud-frontend.md](./references/crud-frontend.md) 写代码，
并对照 [constraints-frontend.md](./references/constraints-frontend.md)（服务端状态的获取方式、hooks 由契约派生的要求与禁止的手写模式都在那里）。

| Step | 任务 | 文件 |
| --- | --- | --- |
| 8a | 域 hooks（查询 / 变更） | `packages/web/src/hooks/queries/xxxs.ts` |
| 8b | 页面组件 | `packages/web/src/pages/xxx/XxxPage.tsx` |

页面结构超出标准列表页（多 Tab、左右分栏、统计卡、虚拟化表格）时读 [ui-patterns.md](./references/ui-patterns.md)。

页面需要展示跨对象上下文时，先读 [entity-relations.md](./references/entity-relations.md)，确认关系语义、权限、缓存失效和详情容器层级，再接入页面。

## 第三阶段：配置与 Mock（Step 9-11）

| Step | 任务 | 文件 | 条件 |
| --- | --- | --- | --- |
| 9 | 页面 / 权限配置 | `packages/shared/src/seed/menus/{段}.ts` + `menus/page-permissions.ts` | 总是 |
| 10 | 种子数据 | `packages/shared/src/seed/{业务域}.ts` + `packages/server/src/db/seed.ts` | 总是 |
| 11 | MSW Mock（`mock(op, resolver)`） | `packages/web/src/mocks/data/xxxs.ts` + `handlers/xxxs.ts` | 仅 Step 0 确认需要时 |

模板见 [seed-config.md](./references/seed-config.md)（Step 9-10）与 [crud-mock.md](./references/crud-mock.md)（Step 11）。

---

## CRUD 完成标准

全部通过才算完成（修改已有模块时同样按本清单核对，差异项见 [module-modification.md](./references/module-modification.md#修改后的验证)）：

- [ ] `pnpm run db:generate && pnpm run db:migrate` 已执行，迁移文件已提交
- [ ] `pnpm run build` 无报错
- [ ] `pnpm run dev:server` 冒烟通过，新接口在 `/api/docs` 中可见且可调用
- [ ] `pnpm run lint` 通过（web 含 Oxlint 与 stylelint；server 含契约编译期检查）
- [ ] `pnpm run format:check` 通过（oxfmt 检查本次变更文件）
- [ ] 按 [后端测试工作流](./references/testing.md) 验证 Server 改动；领域 / 跨域用例已归属，路由变化已审查领域与完整快照
- [ ] `pnpm --filter @zenith/shared run test` 通过（契约 DSL 与类型推导）
- [ ] `pnpm --filter @zenith/web run test` 通过；域 hooks 的失效行为测试已补充
- [ ] 页面实测：查询 / 重置 / 新增 / 编辑 / 删除 / 导出，确认操作后相关列、统计与面板都刷新
      （欠失效比多失效更危险），移动端窄屏同样走一遍
- [ ] Step 0 确认需要 MSW Mock 时，Demo 模式（`VITE_DEMO_MODE=true`）下页面功能完整
- [ ] 打开 [constraints.md](./references/constraints.md) 与 [constraints-frontend.md](./references/constraints-frontend.md)，
      按本次改动涉及的层逐组对照（约束条目本身即核对项）
