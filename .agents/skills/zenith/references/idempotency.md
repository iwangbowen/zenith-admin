# 写命令与幂等（Command Kernel）

涉及非 GET 写接口、请求幂等、`Idempotency-Key`、durable 异步执行、重试、命令状态查询、前端防重复提交或 MSW Mock 写操作时先读本文件。完整运行时约定见 [写命令与幂等](../../../../docs/backend/idempotency.md)。

## 总原则

- 所有非 GET 契约操作都必须声明 `command`；契约门禁会拒绝缺失或语义非法的写操作。
- 同步命令只做数据库写入；外部调用、长耗时操作或可失败副作用必须使用 `durable`。
- 幂等键、请求指纹校验、事务总预算、durable 受理、Worker 执行、结果加密与状态查询全部由 Command Kernel 统一承担。页面、service 和路由不手写幂等中间件或幂等缓存。
- 标准 `Idempotency-Key`（16–128 位 URL 安全字符）由 `command` 元数据推导为请求头，禁止再在契约 `headers` 中重复声明。

## 契约声明

```ts
export const xxxContract = defineContract('/api/xxxs', {
  create: op.post('/', {
    command: { type: 'domain.xxxs.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    access: { permission: 'system:xxx:create' },
    audit: '创建 XXX',
    body: createXxxSchema,
    response: xxxSchema,
    summary: '创建 XXX',
  }),
  run: op.post('/{id}/run', {
    command: durableCommand('domain.xxxs.run'),
    access: { permission: 'system:xxx:update' },
    audit: '执行 XXX',
    params: idParam,
    response: xxxRunResultSchema,
    summary: '执行 XXX',
  }),
});
```

- `execution`：`sync` 仅执行短事务数据库写入，`maxExecutionMs` 默认 1500、上限 2000；`durable` 先返回 `202 Accepted`，由 Worker 执行 effect。
- `idempotency`：
  - `required`：客户端必须携带 `Idempotency-Key`，Web 端由契约调用层自动补齐。
  - `derived`：通过 `deriveKey(input)` 从已校验输入派生幂等键。
  - `natural` / `protocol`：不进入命令账本回放；必须在定义中提供 `idempotencyReason`，或登记在 `packages/shared/src/core/command-idempotency-policy.ts` 白名单。`protocol` 仅限认证、回调、设备接入、上传会话等协议；multipart 仅允许 `read-only-parse`、`upload-part-idempotent`、`upload-protocol` 理由。
- `durable` 仅允许 `required` / `derived`，且不支持 multipart 请求体。
- 辅助构造函数 `syncCommand(type, maxExecutionMs?)` / `durableCommand(type)` 定义在 `@zenith/shared/core`。

## 后端路由

### 同步命令

`defineContractRoute` 自动包装同步命令：校验 `Idempotency-Key` 与 canonical request hash、在事务中设置 `lock_timeout` / `statement_timeout` / `transaction_timeout`、执行 handler 并将成功结果与账本原子提交。失败整体回滚，同 key 可在输入不变时重试。

```ts
const createRoute = defineContractRoute(xxxContract.create, {
  handler: async (c) => c.json(okBody(await createXxx(c.req.valid('json')), '创建成功'), 200),
});
```

- handler 只走当前事务（框架已注入事务执行器），不调用外部系统，不自行提交/回滚事务。
- 同步路由不能声明 `execution: 'durable'`；`defineContractRoute` 遇到 durable 命令会直接抛错。

### Durable 命令

- 自动 payload effect 路由使用 `defineAutoDurableContractRoute`：effect 类型等于契约 `command.type`，输入、操作主体与客户端信息由框架封装为 effect payload，并在 `services/command-effects/` 注册对应 effect handler。
- 需要自定义领域初始状态或多 effect 时使用 `defineDurableContractRoute` 的 `accept`。
- `accept` / `prepare` 在受理事务内执行，只做同步预检、领域初始状态和 effect 写入；禁止外部调用、禁止等待长任务。
- 资源存在性校验、`setAuditBeforeData()` 等受理前检查放在 `prepare`：

```ts
const runRoute = defineAutoDurableContractRoute(xxxContract.run, {
  prepare: async (c) => {
    const before = await ensureXxxExists(c.req.valid('param').id);
    setAuditBeforeData(c, before);
  },
});

// 自定义 effect / 领域初始状态
const customRoute = defineDurableContractRoute(xxxContract.archive, {
  accept: async (c, { tx }) => {
    const before = await ensureXxxExists(c.req.valid('param').id);
    // 在 tx 内写领域初始状态
    return {
      resourceRef: { type: 'xxx', id: before.id },
      effects: [
        {
          effectKey: 'execute',
          effectType: 'domain.xxx.archive',
          payload: { id: before.id },
          retryPolicy: 'none', // 默认；只有副作用本身幂等时才可设 idempotent
        },
      ],
    };
  },
});
```

- Effect Handler 在 `packages/server/src/services/command-effects/` 注册，接收 `{ commandId, commandType, effectKey, effectType, idempotencyKey, payload, tenantId }`。`idempotencyKey` 固定为 `command:<commandId>:effect:<effectKey>`，用于透传外部系统幂等键或业务会话绑定。
- Effect 默认 `retry_policy = 'none'`、`max_attempts = 1`，失败直接进入 `dead`；只有显式 `retryPolicy: 'idempotent'` 的副作用才自动重试（默认 5 次，可配 1..10 次）。声明 `idempotent` 前必须确保外部调用或业务写入支持按 `idempotencyKey` 去重。
- Worker 通过 `command-effects` 队列执行：租约 60s、每 15s 续租、单 effect 执行超时 120s、过期租约按尝试次数收割为 `dead`；失败 effect 会把同命令其它活跃 effect 收敛为终态，finalizer 失败只把命令标为 `failed` 且不重跑已成功 effect。
- 管理员接口 `POST /api/commands/{id}/retry` / `redeliver` 只处理失败命令的死信 effect，不打断仍被 Worker 持有的租约。

## 状态查询与结果脱敏

- `GET /api/commands/{id}` 按当前凭证解析管理端 / 会员 / 开放平台 / `public:` 作用域；匿名访问只可查询 `public:` 作用域命令。
- 状态结果按 `commands.operation_key` 映射回原始契约操作，再执行查看者脱敏策略；缺少操作映射时 fail-closed 返回 500。
- 查询命令状态使用 `useCommandStatus` / `useRecoverableCommand` 或 `api(commandContract.detail, ...)`，禁止绕过契约或自行解密结果。

## 前端调用

- `api()` / `apiRaw()` / `useApiMutation()` / `useSaveMutation()` 自动维护意图幂等键：
  - 同一输入重试复用原键；输入指纹变化时换新键；显式传入 `Idempotency-Key` 时优先使用调用方指定的键。
  - 瞬态失败（网络错误、408、425、429、503、504）保留原键；成功、409、其他终态错误和 durable 终态失败清理或轮换。
  - 页面不得手写 `Idempotency-Key` 生成、清空逻辑，也不得在失败 `catch` 中重置幂等键。
- durable 命令的 `202` 受理记录进入 `sessionStorage` 的 `zenith:commands:v2` 账本（按客户端类型 + 账号 + `commandId` 最多保留 64 条）。
- 管理后台、会员前台和移动审批根组件已挂载 `CommandRecoveryProvider`：全局轮询待恢复命令，终态后移除记录，成功时失效查询缓存。公开账本记录使用匿名 `publicRequest` 查询。
- `apiRaw()` 等待 durable 终态最多约 30s；超时返回 504 并保留恢复记录。需要展示恢复状态时使用 `useRecoverableCommand(op, options)`；页面不另起定时器轮询命令状态。

## MSW Mock

- `mock(op, resolver)` 会对声明了 `command` 且 `kind === 'json'` 的操作自动套用 `runMockCommand`：
  - 校验标准 `Idempotency-Key`（`derived` 使用 `deriveKey`）；
  - canonical request hash 相同回放结果，不同返回 409；
  - 同步命令返回 `Command-Id` / `Idempotency-Replayed` 响应头，并模拟 425 / 503 等内核错误；
  - durable 命令返回 `202 Accepted` 写入内存账本，由 `GET /api/commands/{id}` handler 提供状态查询。
- 有 `command` 元数据的 handler 不得再手写幂等缓存；`resolveIdempotent()` 仅用于未声明 `command` 或显式 `natural` / `protocol` 且确实需要自定义缓存回放的少数接口。
- Mock 状态的 durable 数据与真实接口保持同一状态集合：`pending | succeeded | failed`，失败结果带 `resultStatus` 与 `errorCategory`。

## 数据库与测试

- 命令账本表为 `commands` / `command_results` / `command_effects`；结果与 effect payload 使用 AES-256-GCM `[version][iv][tag][ciphertext]` 存储，AAD 绑定命令/effect 上下文。
- 新写接口至少验证：契约 `command` 元数据、Idempotency-Key 缺失/非法/冲突、重复提交回放、同步失败回滚、durable 状态流转及前端/ Demo 重试语义。
- 契约门禁：`packages/shared/src/contract-command-gates.test.ts`；Command Kernel 集成测试：`packages/server/src/lib/command-kernel/command-kernel.integration.test.ts`（需显式指定隔离 PostgreSQL 测试库）。
