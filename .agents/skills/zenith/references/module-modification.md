# 修改现有模块流程

修改已有模块（而非从零创建）时，按场景选择步骤序列。Step 编号沿用
[SKILL.md](../SKILL.md) 的 CRUD 流程，代码模板见对应主题文件。

改完按[修改后的验证](#修改后的验证)自检。

---

## 场景 1：添加新字段

**后端**

1. **Schema**（Step 1）：在 `db/schema/{业务域}.ts` 的 `xxxs` 表中添加字段
   （时刻列写 `timestamptz()`，纯日期 `date({ mode: 'string' })`）
2. **迁移**（Step 2）：`pnpm run db:generate && pnpm run db:migrate`
3. **Zod Schema**（Step 3）：在 `shared/src/{业务域}/validation.ts` 的 `createXxxSchema` 中添加
   （`updateXxxSchema` 由 `partialForUpdate(createXxxSchema)` 自动派生，新字段的 `.default()` 只作用于创建）
4. **契约实体**（Step 4）：在 `shared/src/{业务域}/contracts/xxxs.ts` 的 `xxxSchema` 中添加字段——
   `Xxx` 类型、路由响应检查、OpenAPI 与 Mock 类型随之更新，无需再改其他声明
5. **Service**（Step 5）：在 `mapXxx()` 中映射，在 `createXxx()` / `updateXxx()` 中处理写入

**前端**

- **域 hooks**（Step 8a）：字段进入列表筛选条件时在契约的 `xxxListQuery` 中添加（hooks 的参数类型随之更新）；
  字段引入了新查询（统计、关联明细）时按 [query-cache.md → key 结构设计](./query-cache.md#key-结构设计)
  挂到合适前缀下，并确认已有 mutation 的 `onSuccess` 覆盖到它
- **页面**（Step 8b）：`columns` 加列（新列写固定 `width`，弹性主列仍只有一个）、Modal 的 `<Form>` 加输入组件；
  需要搜索时在 `SearchParams` 中加字段、在 `ListSearchToolbar` 的 `filters` 槽位加控件（`{...bind('字段')}`）；给操作列增删动作后按
  [ui-patterns.md → 操作列](./ui-patterns.md#操作列) 重算 `width` 并复核内联动作数
- **回填检查**（Step 8a）：工厂生成的 `useSave` 不做回填（见 [query-cache.md](./query-cache.md#标准-crud-与手写-mutation-的边界)），
  新增字段无需额外判断。仅当域内**手写**了带回填的 mutation 时，才按
  [query-cache.md → 落地要求](./query-cache.md#落地要求)重新判断新字段是否让写接口响应与详情接口不再同源

**Mock**（如启用）：在 `mocks/data/xxxs.ts` 与 `mocks/handlers/xxxs.ts` 中添加字段。

---

## 场景 2：修改 API 接口

**改请求参数**

1. 请求体：修改 `shared/src/{业务域}/validation.ts` 中的 schema（Step 3）；查询 / 路径参数：修改契约操作的
   `query` / `params`（Step 4）——路由校验、前端调用类型与 Mock 解析同步生效
2. service 入参类型是 `QueryOutputOf<typeof xxxContract.op>`，随契约自动更新，只需补上新字段的处理逻辑
   （筛选字段加进 `buildXxxWhere` 的 `buildWhere(...)` 实参；Step 5）

**改响应格式**

1. 修改契约实体 `xxxSchema` 或操作的 `response`（Step 4）
2. 更新 `mapXxx()` 的返回字段（Step 5）——handler 的 `c.json(okBody(...))` 按契约类型检查，不一致直接编译失败

**新增 API 端点**

1. 在契约中添加操作 `op.xxx(...)`（Step 4）：后台登录令牌操作必须声明 `access`（权限码 / `'authenticated'` / `platformOnly`），
   写操作声明 `audit`；新权限码先在 `shared/src/{业务域}/permissions.ts` 登记；页面读权限同步到
   `seed/menus/page-permissions.ts`，操作权限只留在注册表/权限目录，纯 API 权限省略 `menu`
2. 在路由文件中 `defineContractRoute(xxxContract.op, { handler })`（认证 / 权限 / 审计按契约自动装配，不写门禁中间件），
   加进 `mountCrud(...)` 的附加路由数组或 `router.openapiRoutes([...])`（Step 6）
3. 在 service 中添加对应业务函数（Step 5）
4. 刷新 `/api/docs` 验证新接口出现
5. 在 `hooks/queries/xxxs.ts` 中用 `useApiQuery` / `useApiMutation(op, { invalidate })` 暴露，失效策略按
   [query-cache.md 的缓存一致性契约](./query-cache.md#缓存一致性契约)选择（Step 8a）
6. 启用 Demo 模式时同步 `mock(xxxContract.op, ...)`（Step 11）

---

## 场景 3：添加关联关系

### 多对一（FK）

1. **Schema**（Step 1）：加外键字段
   `yyyId: integer().references(() => yyys.id, { onDelete: 'set null' })`。
   可空普通关联默认 `set null`；仅当 Yyy 对 Xxx 具有明确生命周期所有权时才使用 `cascade`
2. **Relations**（Step 1）：在 `db/schema/relations.ts` 添加或更新 `xxxsRelations`
3. **迁移**（Step 2）
4. **Zod Schema**（Step 3）：在创建 schema 中添加 `yyyId`
5. **Service**（Step 5）：`mapXxx()` 用 RQB 读关联数据（`with: { yyy: { columns: { name: true } } }`）；
   写入时校验外键存在（`ensureYyyExists()`）
6. **契约实体**（Step 4）：添加关联字段（如 `yyyName: z.string().nullable()`）
7. **前端**（Step 8）：表格列显示关联字段；表单用 `<Form.Select>`，选项**复用 Yyy 域导出的共享
   lookup hook**（`useAllYyys`），见 [query-cache.md → 下拉源必须归属所有者域](./query-cache.md#下拉源必须归属所有者域)。
   若 Yyy 的增删改会改变本列表的展示，在 Yyy 域 mutation 的 `onSuccess` 中补上对应失效

### 多对多

1. **Schema**（Step 1）：创建联结表 `xxxYyys`，在 `relations.ts` 添加两侧 relations
2. **迁移**（Step 2）
3. **Zod Schema**（Step 3）：在 `createXxxSchema` 添加 `yyyIds: z.array(z.number().int()).default([])`
   （`updateXxxSchema` 经 `partialForUpdate` 派生后该字段无默认值，省略即不改动关联；
   服务层只在 `yyyIds !== undefined` 时重写联结表）
4. **Service**（Step 5）：`db.transaction()` 包裹主表写入 + 关联写入；实现
   `setXxxYyys(executor, xxxId, yyyIds)`（先删后插）；RQB 查询用 `with: { xxxYyys: { with: { yyy: true } } }`
5. **契约实体**（Step 4）：添加 `yyys` 嵌套对象与 `yyyIds` 数组
6. **前端**（Step 8）：表单用 `<Form.Select mode="multiple">`，选项复用所有者域的共享 lookup hook
7. **失效链路**（Step 8a）：子资源写入失效对应子键；若列表渲染了该子资源的派生列（如 `userCount`），
   按契约的「子资源写入」一行处理，一并失效 `lists`

---

## 场景 4：修改枚举值

> pgEnum / TS union type / Zod enum 三端必须同步。

1. **常量数组**（Step 3-4）：在 `shared/src/{业务域}/constants.ts` 的 `XXX_TYPES` 中添加新值，
   同步 `XXX_LABELS` / `XXX_OPTIONS`
2. **pgEnum**（Step 1）：在 `db/schema/{业务域}.ts` 的 `pgEnum` 中添加新值
3. **迁移**（Step 2）：Drizzle 会生成 `ALTER TYPE ADD VALUE`
4. **前端字典**（Step 8）：枚举值在字典中展示时，确认 `useDictItems` 或字典种子包含新值
5. **MSW Mock**（Step 11）：如需要，更新 mock 数据中的枚举值

`validation.ts` 通过 `z.enum(XXX_TYPES)` 引用常量数组，无需单独改动。

---

## 场景 5：删除字段或表

按依赖倒序移除，避免中间状态编译不过：

1. **前端**（Step 8）：先从页面、表单、表格列中移除
2. **Service**（Step 5）：`mapXxx()` 与业务逻辑
3. **Shared**（Step 3-4）：`validation.ts` 与契约 `contracts/xxxs.ts`
4. **Schema**（Step 1）→ **迁移**（Step 2）
5. **MSW Mock**（Step 11）

> ⚠️ 删除数据库字段不可逆。生产环境建议先标记废弃，观察一段时间后再删除。

---

## 场景 6：业务模块接入审批

按 [业务模块接入工作流](../../../../docs/workflow/business-integration.md) 实现业务表单内的流程预览、实际审批信息与轮次查看。
该文档是本场景的唯一流程规范；公共容器接法、业务与工作流权限边界、契约、seed / Mock 同步要求不在此重复。

---

## 场景 7：接入跨对象关联视图

当模块需要从详情查看关联对象、从关联对象反查来源、展示业务时间线或在折叠分组上提示是否有内容时，按
[entity-relations.md](./entity-relations.md) 实施，不在页面内复制一套关系查询逻辑。

1. **Shared 目录与契约**：登记实体类型、详情能力和安全详情路由；关系分组、对象引用、分页和 `summaryState` 只在
   `shared/src/platform/contracts/entity-relations.ts` 定义。
2. **Server 锚点与 Provider**：增加 Resolver / Provider，声明 source、target、权限和适用条件；列表、摘要和目标详情必须复用同一租户、数据范围和目标权限。摘要只返回 `has-data`、`empty`、`attention`、`unavailable`，不返回数量。
3. **Web 入口**：列表列使用 `entityRelationColumn()`；标准详情 SideSheet / 面板直接嵌入 `EntityContextView`，关联项通过精确详情深链下钻。操作日志等已有专用关联列的页面，保留该列，详情弹窗不重复嵌入关联区。
4. **缓存与 Mock**：关系写入、解除和业务状态变化后失效关系查询；Demo 模式同步关系分组、摘要状态和目标权限，不用全量数据绕过授权。
5. **验证**：补契约 / Provider / 权限 / 缓存测试；浏览器检查空、有数据、异常三种摘要状态、详情下钻和刷新时内容位置稳定。

## 场景 8：调整租户归属或平台全局表

1. **Schema**：租户表使用 `tenantId: tenantIdColumn()` 并从 `./pg-core` 导入 `pgTable`；平台级全局表不建 `tenant_id`，不得启用租户 RLS。租户级业务配置不得留在平台全局表；平台默认行与租户副本由 seed / `createTenant()` 补齐。
2. **分类与清单**：同步更新 `rls-table-classification.json`、`tenant-table-audit.json` 及 `docs/backend/tenant-table-audit.md`，保持严格 / 继承 / 平台全局三类与文档一致。
3. **迁移**：`pnpm run db:generate` 生成增量迁移并自动为新增租户表补齐 `FORCE ROW LEVEL SECURITY`；`db:migrate` 迁移后校验全部租户表的 `ENABLE` / `FORCE` / `tenant_isolation`。普通新增租户表不需要重建基线；重跑 `db:generate` 应无漂移。
4. **门禁与接口**：平台共享配置 / 平台运维 / 基础设施 / 开放平台配置管理接口声明 `platformOnly: 'multi-tenant'`；平台页面路径同步 `lib/page-access.ts` 的 `platformPaths`；公开只读 / 升级接口、CMS 站点 ACL 与账户级通知偏好按各自边界处理。
5. **验证**：运行 `rls-baseline.test.ts`、`migration-baseline.test.ts`、`tenant-table-audit.test.ts`、`tenant-isolation.test.ts` 与 `contract-rls-gates.test.ts`；需要真实 PostgreSQL 验证时显式设置 `RLS_TEST_DATABASE_URL` 运行集成测试。

## 修改后的验证

Server 测试范围与新增用例归属按 [后端测试工作流](./testing.md) 执行；共享基础设施和测试工具变更保留全量门禁。

按 [SKILL.md → CRUD 完成标准](../SKILL.md#crud-完成标准) 逐项核对（迁移 / build / lint / 测试 / 页面实测 / Mock / 约束对照），另加两项：

- [ ] `/api/docs` 中接口定义已更新
- [ ] 操作日志 diff 正常显示变更字段；写接口返回 `okBody(null, ...)` 但需展示变更后状态时，
      已调用 `setAuditAfterData(c, after)`（见 [backend-patterns.md](./backend-patterns.md#操作日志变更-diff)）
