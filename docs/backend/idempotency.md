# 写命令与幂等（Command Kernel）

业务写接口的请求幂等、同步事务预算、durable 异步执行、加密结果快照和事务性副作用由统一的 PostgreSQL **Command Kernel** 承担。

## 数据模型

| 表 | 说明 |
| --- | --- |
| `commands` | 窄命令账本：`tenant_id`、显式 `scope_mode`（`tenant` / `platform` / `tenantless` / `system`）、`scope_key`、`operation_key`（`METHOD /api/full/path`）、`command_type`、幂等键哈希、canonical request hash、`execution_mode`、`status`（`pending` / `succeeded` / `failed`）、结果状态码/摘要、`resource_ref`、`last_error`、`correlation_id`、`expires_at`、`completed_at` |
| `command_results` | 与命令 1:1 的加密结果快照（`result_encrypted bytea`、`result_bytes`），只保存终态结果；明文结果 JSON 上限 64KB |
| `command_effects` | 事务性 Outbox：`effect_key`、`effect_type`、加密 payload、`retry_policy`（`none` / `idempotent`）、`status`（`pending` / `leased` / `succeeded` / `dead`）、`attempts` / `max_attempts`、`next_run_at`、租约持有者/过期时间与 `last_error` |

- 三张表均带 `tenant_id` 与严格 RLS，`scope_mode` 与 `tenant_id` 通过 CHECK 约束保持一致；`platform` / `tenantless` / `system` 命令的 `tenant_id` 必须为 `NULL`。
- `commands_idempotency_uq (scope_key, command_type, idempotency_key_hash)` 约束带幂等键的命令；`commands_expires_idx` 索引 `succeeded` / `failed` 终态行。
- `command_effects_pending_idx` 索引 `pending` effect，`command_effects_leased_idx` 索引 `leased` 的租约过期时间；调度、租约与尝试次数只属于 `command_effects`。
- 清理任务按 `expires_at <= clock_timestamp()` 删除终态且无活跃 effect 的命令，并级联删除结果与副作用行。
- Worker 与 API 共享同一命令账本；Worker 恢复数据库作用域只使用持久化的 `scope_mode + tenant_id`。

## 契约声明

每个非 GET 契约操作声明 `command`：

```ts
command: {
  type: 'payment.order.create',
  execution: 'sync', // sync | durable
  idempotency: 'required', // required | derived | natural | protocol
  maxExecutionMs: 1500,
}
```

- `required`：客户端必须携带标准 `Idempotency-Key`（16–128 位 URL 安全字符）；Web 端 `api()` / `apiRaw()` / `useApiMutation` / `useSaveMutation` 按请求输入指纹自动生成并维护生命周期。
- `derived`：服务端通过 `deriveKey` 从已校验输入派生幂等键，仍受 canonical request hash 约束。
- `natural` / `protocol`：不进入命令回放。契约门禁要求显式语义理由：在契约命令定义中提供 `idempotencyReason`，或登记在 `packages/shared/src/core/command-idempotency-policy.ts` 的白名单中；未声明且未登记会在定义契约时抛错。`protocol` 仅限认证、回调、设备接入、上传会话等协议；multipart 仅允许 `read-only-parse`、`upload-part-idempotent`、`upload-protocol` 理由；`durable` 仅允许 `required` / `derived` 且不支持 multipart。
- 公开聊天 Webhook `public.chat.webhook.token.post` 使用 `required` 同步命令。
- 同步命令只做数据库写入；需要外部调用、长耗时或可失败的副作用时使用 `durable`。

## 同步命令执行

1. 校验 `Idempotency-Key` 与 `commandType + 校验后的 params/query/body` 的 canonical request hash。
2. 在 PostgreSQL 事务内将 `lock_timeout` 设为 250ms，把 `statement_timeout` 与 `transaction_timeout` 都设为 `maxExecutionMs`（默认 1500ms，最大 2000ms），同时设置 `idle_in_transaction_session_timeout = 5000ms`，从数据库侧强制**整个事务**的总时间预算。
3. 用 `pg_try_advisory_xact_lock` 抢占同一幂等意图的互斥锁；拿不到锁返回 `425 Too Early`，唯一索引兜底并发。
4. Handler 在同一事务内执行；成功才插入一条 `succeeded` 账本行与加密结果快照。失败（含业务异常、超时）整体回滚，不留下失败命令行，同一 key 可在输入不变时重试。
5. 同 key 重放时校验 request hash 与 `request_hash_version`：一致则返回加密结果快照，不一致返回 `409`；账本处于非成功状态时拒绝重放并映射错误。
6. 同步命令成功后的通知 / WebSocket / 审计等事务性副作用通过 `deferTransactionEffectIfActive` 延后到提交后执行。

常见错误码：

| 情况 | HTTP | reason |
| --- | --- | --- |
| 缺少或非法 `Idempotency-Key` | 400 | `idempotency_key_required` / `idempotency_key_invalid` |
| 同 key 不同请求 | 409 | `idempotency_key_conflict` |
| 同 key 正在执行或等锁超时 | 425 + `Retry-After: 1` | `idempotency_in_progress` |
| 同步事务超过总预算被回滚 | 503 + `Retry-After: 1` | `command_timeout` |
| 结果载荷超过上限 | 413 | `command_payload_too_large` |
| 加密结果校验 / 解密失败 | 500 | `command_payload_corrupt` |

## Durable 命令与副作用

- 路由层：同步命令使用 `defineContractRoute`；durable 命令必须使用 `defineDurableContractRoute` 或 `defineAutoDurableContractRoute`，`defineContractRoute` 拒绝 durable 操作。`defineAutoDurableContractRoute` 的 `prepare` 在受理事务内执行资源存在性校验、受理前审计快照等同步预检；`accept` / `prepare` 不调用外部系统，也不执行最终业务副作用。
- `createDurableCommand` 在事务内写入 `commands`（`pending`）以及 `accept` 回调产生的领域初始状态与 `command_effects`，返回 `commandId` 并响应 `202 Accepted`；`accept` 事务同样受 `COMMAND_DURABLE_ACCEPT_TIMEOUT_MS = 2000ms` 的 statement / transaction 总预算约束。HTTP 线程不执行外部调用。
- Worker 通过 `command-effects` 队列领取到期 effect：租约 60s、执行中每 15s 续租、Handler 超时 120s；最终通过 `lease_owner` fencing 条件更新状态，避免过期 Worker 覆盖新结果。
- 过期 `leased` effect 被重新领取前检查 `max_attempts`：尝试次数已耗尽的过期租约直接收割为 `dead`，同时把命令与其它活跃 effect 收敛为失败。
- 默认 effect `retry_policy = 'none'`、`max_attempts = 1`：失败直接进入 `dead`，不自动重试；只有显式声明 `retry_policy = 'idempotent'` 的副作用（支付渠道下单/退款/转账/分账撤销及支付链接下单等）才按 1s 起的指数退避自动重试（默认 5 次，可配 1..10 次）。
- Effect Handler 接收确定性 `idempotencyKey = command:<commandId>:effect:<effectKey>`，用于透传外部系统或业务分配器的幂等键；支付链接下单等幂等副作用按该键与 `commandId` 绑定会话/订单，重试不会新建支付会话。
- Effect 成功确认时先写 `command_effects` 成功状态与结果快照，再在处理多 effect 命令时锁定命令行检查是否仍有活跃/死信 effect，最后执行 finalizer。Finalizer 失败只把命令标为 `failed` 并在重试时重新执行 finalizer，不会重复执行已成功的 effect。结果超过 64KB 时降级为不保存结果快照并写入提示消息，不回滚副作用。
- 失败 effect 进入 `dead` 时同命令的其它活跃 effect 会被终止，命令标为 `failed`；管理员可通过命令接口重试 / 重投 dead effect。`retry` 接口仅重置 `dead` effect，不打断仍被 Worker 持有的租约。

## 结果加密、查询与脱敏

- `command_results.result_encrypted` 与 `command_effects.payload_encrypted` 使用 AES-256-GCM 二进制信封 `[version 1B][iv 12B][tag 16B][ciphertext]`（`bytea`）；AAD 绑定结果上下文 `command:<commandId>:result` 或 effect 上下文 `command:<commandId>:effect:<effectKey>`。
- 解密失败（密文损坏、AAD 不匹配、密钥错误、读取密钥失败）统一抛出 `CommandKernelError(500, 'command_payload_corrupt')`（fail-closed）。
- 状态查询 `GET /api/commands/{id}` 用请求凭证解析管理端 / 会员 / 开放平台 / `public:` 作用域并叠加 RLS；返回结果前通过 `operation_key` 映射回原始契约操作，再按当前查看者的数据脱敏策略执行 `applyDataMaskingToData`。缺少操作映射时拒绝返回结果（500）。
- 结果快照只保存终态结果与摘要；业务过程状态通过 `resourceRef` 指向资源接口查询。
- 匿名访问 `GET /api/commands/{id}` 只能命中 `public:` 作用域命令。

## 前端命令客户端

- 意图幂等键生命周期统一在 `packages/web/src/lib/command-idempotency.ts` 与 `contract-query.ts`：`apiRaw()` / 直接 `api()` 写请求按「客户端类型 + 账号 + 命令类型」维护进程级意图槽，`useApiMutation` / `useSaveMutation` 使用组件内意图状态；输入签名变化自动换键，成功 / 409 / 其他终态错误 / durable 终态失败清理或轮换，网络失败、408、425、429、503、504 等瞬态错误保留原键。
- Durable `202` 受理后记录到 `sessionStorage` 的 `zenith:commands:v2` 全局账本，按「客户端类型 + 账号 + commandId」存储多条待恢复记录；非法或版本不匹配的账本按空账本处理并移除。
- `apiRaw()` 最多等待约 30s 获取终态；超时返回 504 并保留恢复记录。`CommandRecoveryProvider` 挂载在管理后台、会员前台与移动审批根组件，使用对应独立客户端（公开记录使用匿名 `publicRequest`）持续轮询恢复，终态后清理记录并在成功时失效查询缓存；`useRecoverableCommand()` 作为页面级读取入口读取全局账本。
- 公开支付链接页面由统一生命周期管理意图键：瞬态失败保留原键，成功或明确终态失败后轮换；页面不得在 `catch` 中手动清空或重新生成幂等键。

## 测试入口

- 契约语义门禁：`packages/shared/src/contract-command-gates.test.ts`
- 前端意图键与恢复账本：`packages/web/src/lib/command-client.test.ts`、`command-idempotency.test.ts`、`command-status.test.ts`
- Command Kernel 真实 PostgreSQL 故障注入：`packages/server/src/lib/command-kernel/command-kernel.integration.test.ts`
