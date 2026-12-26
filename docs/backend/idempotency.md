# 写命令与幂等（Command Kernel v2）

业务写接口的请求幂等、同步事务预算、durable 异步执行、加密结果快照和事务性副作用由统一的 PostgreSQL **Command Kernel** 承担。
v2 不保留历史命令数据兼容：`0004_command_kernel_v2.sql` 直接重建三张命令账本表与状态枚举，并移除旧的 `async_tasks.command_id` 关联列。

## 数据模型

| 表 | 说明 |
| --- | --- |
| `commands` | 窄命令账本：`tenant_id`、显式 `scope_mode`（`tenant` / `platform` / `tenantless` / `system`）、`scope_key`、`operation_key`（`METHOD /api/full/path`）、`command_type`、幂等键哈希、canonical request hash、`execution_mode`、`status`（`pending` / `succeeded` / `failed`）、结果状态码/摘要、`resource_ref`、`last_error`、`correlation_id`、`expires_at`、`completed_at` |
| `command_results` | 与命令 1:1 的加密结果快照（`result_encrypted bytea`、`result_bytes`），不保存输入载荷与重复错误密文；明文结果 JSON 上限 64KB |
| `command_effects` | 事务性 Outbox：`effect_key`、`effect_type`、加密 payload、`retry_policy`（`none` / `idempotent`）、`status`（`pending` / `leased` / `succeeded` / `dead`）、`attempts` / `max_attempts`、`next_run_at`、租约持有者/过期时间与 `last_error` |

- 三张表均带 `tenant_id` 与严格 RLS，`scope_mode` 与 `tenant_id` 通过 CHECK 约束保持一致；`platform` / `tenantless` / `system` 命令的 `tenant_id` 必须为 `NULL`。
- `commands_idempotency_uq (scope_key, command_type, idempotency_key_hash)` 只覆盖带幂等键的命令；`commands_expires_idx` 只覆盖 `succeeded` / `failed` 终态行。
- `command_effects_pending_idx` 只覆盖 `pending`，`command_effects_leased_idx` 只覆盖 `leased` 的租约过期时间；不再在 `commands` 上维护无用的尝试次数 / 租约 / 调度列。
- 清理任务按 `expires_at <= clock_timestamp()` 删除终态且无活跃 effect 的命令，并先级联删除结果与副作用行。
- Worker 与 API 共享同一命令账本；Worker 恢复数据库作用域只使用持久化的 `scope_mode + tenant_id`，不再从 `scope_key` 字符串猜测平台权限。

## 契约声明

写接口在 `@zenith/shared/core` 的契约 `op` 中声明 `command`：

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
- `natural` / `protocol`：不进入命令回放。**契约门禁要求显式语义理由**：在契约命令定义中提供 `idempotencyReason`，或登记在 `packages/shared/src/core/command-idempotency-policy.ts` 的白名单中；未声明 / 未登记会在定义契约时直接抛错。`protocol` 仅限认证、回调、设备接入、上传会话等协议；multipart 仅允许只读解析、分片上传幂等或上传协议理由；`durable` 禁止 `natural` / `protocol`。公开聊天 Webhook `public.chat.webhook.token.post` 已从 `natural` 迁移为 `required` 同步命令。
- 同步命令只做数据库写入；需要外部调用、长耗时或可失败的副作用时使用 `durable`。

## 同步命令执行

1. 校验 `Idempotency-Key` 与 `commandType + 校验后的 params/query/body` 的 canonical request hash。
2. 在 PostgreSQL 事务内将 `lock_timeout` 设为 250ms，把 `statement_timeout` 与 PG18 `transaction_timeout` 都设为 `maxExecutionMs`（默认 1500ms，最大 2000ms），同时设置 `idle_in_transaction_session_timeout = 5000ms`，从数据库侧强制**整个事务**的总时间预算。
3. 用 `pg_try_advisory_xact_lock` 抢占同一幂等意图的互斥锁；拿不到锁返回 `425 Too Early`，唯一索引兜底并发。
4. Handler 在同一事务内执行；成功才插入一条 `succeeded` 账本行与加密结果快照。失败（含业务异常、超时）整体回滚，不留下失败命令行，同一 key 可在输入不变时重试。
5. 同 key 重放时校验 request hash 与 `request_hash_version`：一致则返回加密结果快照，不一致返回 `409`；已失败等不可重放状态按错误映射。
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

- `createDurableCommand` 在事务内写入 `commands`（`pending`）以及 `accept` 回调产生的领域初始状态与 `command_effects`，返回 `commandId` 并异步 `202 Accepted`；`accept` 事务同样受 `COMMAND_DURABLE_ACCEPT_TIMEOUT_MS = 2000ms` 的 statement / transaction 总预算约束。HTTP 线程不执行外部调用。
- Worker 通过 `command-effects` 队列领取到期 effect：租约 60s、执行中每 15s 续租、Handler 超时 120s；最终通过 `lease_owner` fencing 条件更新状态，避免过期 Worker 覆盖新结果。
- 过期 `leased` effect 被重新领取前先检查和 `max_attempts`：尝试次数已耗尽的过期租约直接收割为 `dead`，同时把命令与其它活跃 effect 收敛为失败，不会永久卡在 `leased`。
- 默认 effect `retry_policy = 'none'`、`max_attempts = 1`：失败直接 `dead`，不自动重试；只有显式声明 `retry_policy = 'idempotent'` 的业务（当前为支付渠道下单/退款/转账/分账撤销及支付链接下单等）才按 1s 起的指数退避自动重试（默认 5 次，可配 1..10 次）。
- Effect Handler 接收确定性 `idempotencyKey = command:<commandId>:effect:<effectKey>`，用于透传外部系统或业务分配器的幂等键；支付链接下单等幂等副作用按该键与 `commandId` 绑定会话/订单，重试不会新建支付会话。
- Effect 成功确认时先写 `command_effects` 成功状态与结果快照，再在处理多 effect 命令时锁定命令行检查是否仍有活跃/死信 effect，最后执行 finalizer。Finalizer 失败只把命令标为 `failed` 并在重试时重新执行 finalizer，不会重复执行已成功的 effect。结果超过 64KB 时降级为不保存结果快照并写入提示消息，不回滚副作用。
- 失败 effect 进入 `dead` 时同命令的其它活跃 effect 会被终止，命令标为 `failed`；管理员可通过命令接口重试 / 重投 dead effect。`retry` 接口仅重置 `dead` effect，不打断仍被 Worker 持有的租约。

## 结果加密、恢复与脱敏

- `command_results.result_encrypted` 与 `command_effects.payload_encrypted` 使用 AES-256-GCM 二进制信封 `[version 1B][iv 12B][tag 16B][ciphertext]`（`bytea`）；AAD 绑定结果上下文 `command:<commandId>:result` 或 effect 上下文 `command:<commandId>:effect:<effectKey>`。
- 解密失败（密文损坏、AAD 不匹配、密钥错误、读取密钥失败）不再静默返回 `null`，统一抛出 `CommandKernelError(500, 'command_payload_corrupt')`（fail-closed）。
- 状态查询 `GET /api/commands/{id}` 用请求凭证解析管理端 / 会员 / 开放平台 / `public:` 作用域并叠加 RLS；返回结果前通过 `operation_key` 映射回原始契约操作，再按当前查看者的数据脱敏策略执行 `applyDataMaskingToData`。缺少操作映射时拒绝返回结果（500）。
- 结果快照只保存终态结果与摘要，不保存输入快照；业务过程状态通过 `resourceRef` 指向资源接口查询。

## 前端命令客户端

- 意图幂等键生命周期统一在 `packages/web/src/lib/command-idempotency.ts` 与 `contract-query.ts`：`apiRaw()` / 直接 `api()` 写请求按「客户端类型 + 账号 + 命令类型」维护进程级意图槽，`useApiMutation` / `useSaveMutation` 使用组件内意图状态；输入签名变化自动换键，成功 / 4xx / 409 / durable 终态失败清理或轮换，425 / 429 / 503 / 504 / 网络失败保留原键。
- Durable 202 受理后记录到 `sessionStorage` 的 `zenith:commands:v2` 全局账本，按「客户端类型 + 账号 + commandId」存储多条待恢复记录；首次访问自动清理旧版本 `zenith:command:*` 单命令键。
- `apiRaw()` 最多等待约 30s 获取终态；超时返回 504 并保留恢复记录。`CommandRecoveryProvider` 挂载在管理后台、会员前台与移动审批根组件，使用对应独立客户端（公开记录使用匿名 `publicRequest`）持续轮询恢复，终态后清理记录并在成功时失效查询缓存；`useRecoverableCommand()` 作为页面级兼容入口读取全局账本。
- 公开支付链接页面不再在失败 `catch` 中清空意图键，由统一生命周期在瞬态失败时保留键、成功或明确终态失败后轮换。

## 迁移备注

- `0004_command_kernel_v2.sql` 删除历史 `command_payloads`、旧命令表/枚举与 `async_tasks.command_id`，重建 `commands` / `command_results` / `command_effects`，并应用严格 RLS 与 `FORCE ROW LEVEL SECURITY`。
- 任务中心 `async_tasks` 不再持有触发命令外键；命令与异步任务通过业务输入/结果中的标识关联，内部 `dedupe_key` 仍负责事件消费与定时任务的业务去重。
- 契约门禁测试位于 `packages/shared/src/contract-command-gates.test.ts`，Command Kernel 真实 PostgreSQL 故障注入测试位于 `packages/server/src/lib/command-kernel/command-kernel.integration.test.ts`。
