# 写命令与幂等（Command Kernel）

业务写接口的请求幂等、同步事务预算、durable 异步执行、加密结果快照和事务性副作用由统一的 PostgreSQL **Command Kernel** 承担。

## 数据模型

| 表 | 说明 |
| --- | --- |
| `commands` | 窄命令账本：租户、调用方 `scope_key`、命令类型、请求指纹、状态、租约与过期时间 |
| `command_payloads` | 与命令 1:1 的加密输入 / 结果 / 错误载荷（明文字节上限 64KB，绝对上限 128KB） |
| `command_effects` | 事务性 Outbox；外部 HTTP、通知、Webhook、投递等副作用在命令事务内写入，由 Worker 执行 |

- 三张表均带可空 `tenant_id`、使用 `db/schema/pg-core.ts` 包装的 `pgTable` 声明，自动启用严格 `tenant_isolation` 策略与 `FORCE ROW LEVEL SECURITY`。
- 命令表按 `rls-table-classification.json` 归入 `strictTenantTables`；普通租户作用域不能读写 `tenant_id IS NULL` 的平台 / tenantless 命令。
- 唯一索引 `commands_idempotency_uq (scope_key, command_type, idempotency_key_hash)` 仅覆盖有幂等键的命令；调度与清理使用部分索引，终态命令不进入调度索引。
- 热表不按时间分区；过期清理任务按 `expires_at` 小批量删除子表与主表，活跃命令不清理。

## 契约声明

写操作在 `@zenith/shared/core` 的契约 `op` 上声明 `command`：

```ts
command: {
  type: 'payment.order.create',
  execution: 'sync', // 或 durable
  idempotency: 'required', // required | derived | natural | protocol
  maxExecutionMs: 1500,
}
```

- `required`：客户端必须携带标准 `Idempotency-Key`（16–128 位 URL 安全字符），Web `api()` / `useApiMutation` / `useSaveMutation` 会按提交意图自动生成并在错误重试时复用。
- `derived`：服务端通过 `deriveKey` 从已校验输入派生（如回调事件 ID）。
- `natural` / `protocol`：不走命令回放。天然幂等（事件采集、分片上传）与认证协议（登录、刷新令牌、OAuth2/OIDC/SAML、MFA）显式声明。
- 同步命令只允许纯数据库轻量写入；需要外部调用或长耗时的命令必须声明 `durable`。

## 同步命令执行

1. 校验标准 `Idempotency-Key`，按 `commandType + 校验后的 params/query/body` 计算版本化 canonical request hash。
2. 在 PostgreSQL 事务内设置 `lock_timeout = 250ms`、命令预算内的 `statement_timeout` 与 `idle_in_transaction_session_timeout`。
3. 使用 `pg_try_advisory_xact_lock` 非阻塞抢占同一命令键；无法立即取得返回 `425 Too Early`，不占连接等待唯一索引。
4. 命中已有成功命令时校验请求指纹：相同则解密结果快照回放，不同返回 `409`。
5. Handler 通过 `withDbExecutor(tx)` 在同一事务中执行并返回结构化业务结果；结果序列化后检查大小上限并加密保存。
6. 提交后只做 best-effort 唤醒副作用 Worker，不在事务或 API 线程内执行外部副作用。

错误码：

| 场景 | HTTP | reason |
| --- | --- | --- |
| 缺少或非法 `Idempotency-Key` | 400 | `idempotency_key_required` / `idempotency_key_invalid` |
| 同 key 不同请求内容 | 409 | `idempotency_key_conflict` |
| 同 key 正在处理 / 锁等待超时 | 425 + `Retry-After: 1` | `idempotency_in_progress` |
| 同步命令超出事务预算并回滚 | 503 + `Retry-After: 1` | `command_timeout` |
| 输入 / 结果 / 副作用超过载荷上限 | 413 | `command_payload_too_large` |

## Durable 命令与副作用

- `createDurableCommand` 在提交事务内写 `commands + command_payloads + command_effects + 领域初始状态`，返回 `commandId` 与 `pending` 状态；HTTP 线程不执行外部调用。
- 副作用 Worker 通过独立队列 `command-effects` 领取到期 effect：租约 + `lease_owner` fencing、指数退避、最大尝试次数与 `dead` 死信。
- 每条 effect 在命令所属租户 / 平台 / tenantless 的数据库作用域中运行；外部调用使用 `commandId + effectKey` 或领域业务单号作为确定性渠道幂等键。
- 同步命令提交的后续副作用同样写入 `command_effects`，由该队列执行；命令状态查询接口为 `GET /api/commands/{id}`，按 `scope_key` 与 RLS 双重隔离。

## 结果回放与脱敏

- 命令账本只保存结构化业务结果，不保存 HTTP 原始响应文本或 Cookie。
- 首次响应、命令回放和状态查询都会经数据脱敏边界 `applyDataMaskingToData` / `withDataMasking` 按当前查看者权限重新打码；`withDataMasking` 不再劫持 `c.json`。
- 命令结果是执行瞬间的快照；业务最新状态通过 `resourceRef` 指向资源接口查询。大列表 / 导出结果必须返回资源引用，不能塞入命令结果。

## 规范指纹（`request_hash_version = 1`）

- 仅计算 `commandType` 与 Zod 校验后的 params / query / body，不直接哈希原始 HTTP 报文。
- 对象键递归排序；值为 `undefined` 的字段省略；`null` 与字段缺失语义不同；数组默认保持顺序，无序业务数组由命令 `canonicalize` 显式排序。
- 数字拒绝 `NaN / Infinity`，`-0` 归一为 `0`；拒绝 bigint、函数、Symbol、Date 等非 JSON 普通对象。金额与编号使用字符串 schema。
- 文件流不进入 canonical JSON：上传阶段按 `uploadId + partNumber` 自然幂等，命令只引用 `fileId` / `sha256` / `objectKey`。

## 迁移状态与约束

- 新的写接口必须声明 `command`；契约门禁已清空并删除历史基线清单，所有非 GET 接口未声明 `command` 会直接失败。旧 Redis `idempotencyGuard` 与支付 / 导出 / 任务 / CMS 表上的请求幂等字段已删除。
- 声明为 `durable` 且未手写 `accept` 的契约路由统一使用通用受理：accept 只把校验后的 `params / query / body`、操作者快照、客户端地址与可见的分享会话写入 `command_effects`，Worker 恢复 `currentUser()` / 会员身份后执行 `services/command-effects/` 中注册的领域 effect handler。effect 返回的数据即命令最终结果；4xx `HTTPException` 视为永久失败并记录对应状态码，未知 / 5xx 错误按退避重试并受最大尝试次数约束。
- 同步命令提交后的通知、WebSocket 推送、任务入队、领域事件唤醒、CMS 缓存失效与后台任务启动等后续动作统一通过 `deferTransactionEffectIfActive` 延后到事务提交之后，避免事务回滚后仍触发外部副作用。
- multipart 协议型接口不进入通用 durable 输入快照，而是保留路由处理器并声明 `natural` 幂等；仅提交异步任务且本身只做数据库写入的接口使用 `sync` 命令。
- Command 状态查询 `GET /api/commands/{id}` 按凭证自动解析作用域（管理端 / 会员 / 开放平台 / public）；公开页面刷新后可凭 sessionStorage 中保存的 commandId 恢复轮询；日志自动携带 `commandId` 与 `correlationId`，Prometheus 暴露命令吞吐、冲突、超时、时延与 backlog / effect 指标。
- 已迁移示例：`POST /api/workflows/instances` 使用同步命令 `workflow.instance.create`，原 `workflow_launch_receipts` 表已由 `0005_lethal_loki.sql` 删除；命令回放返回发起瞬间的实例快照。
- 已迁移示例：`POST /api/export-jobs` 使用同步命令 `export.job.create` 与标准 `Idempotency-Key`，原 `export_jobs.request_key` 列及请求体 `idempotencyKey` 已由 `0006_shallow_sersi.sql` 删除；定时模板调度通过内部派生键复用同一命令。
- 已迁移示例：工作流审批动作 `approve` / `reject` / `transfer` / `delegate` / `add-sign` / `reduce-sign` / `return`、批量审批与离职交接均迁移为 `workflow.task.*` 同步命令，统一使用标准 `Idempotency-Key` 并移除 Redis `idempotencyGuard`。
- 已迁移示例：意见反馈提交、演示请假提交与权限治理（授权撤销、复核批次 / 条目、策略更新）迁移为同步命令，统一经 Command Kernel 处理幂等与事务。
- 已迁移示例：CMS 静态化 / 发布 / 站群重建 / 内容分发与会员营销抽奖迁移为同步命令，统一使用标准 `Idempotency-Key` 并移除旧 Redis `idempotencyGuard`。
- 已迁移示例：会员积分 / 钱包人工调整与退款、优惠券发放 / 核销、签到 / 补签 / 领券 / 兑换券、会员成长值调整、会员 CMS 投稿 / 订阅 / 评论 / 问卷提交迁移为同步命令。
- 已迁移示例：支付下单 / 退款（申请与审批）/ 转账（发起与审批）/ 分账冲正、签约代扣 / 预授权 / 投诉处理、开放平台支付意图与退款、会员钱包充值 / VIP 购买 / 自动续费签约·解约·扣款、支付链接公开下单、公众号二维码与群发迁移为 `durable` 命令；HTTP accept 只落库并写 `command_effects`，渠道调用由效果 Worker 执行，前端 `api()` 在 202 后自动轮询命令状态获取最终结果。旧 Redis `idempotencyGuard`、`payment_attempt_requests` 以及支付退款 / 转账 / 分账冲正表上的 `idempotency_key`、`request_hash` 字段已由迁移 `0007_payment_idempotency_cleanup.sql` 删除。
- 公开支付链接命令通过链接 token 解析可信租户并写入租户级 `scope_key`，避免公开路由命令落入默认 system scope。
- 公开 CMS 互动问卷提交迁移为同步命令并使用标准 `Idempotency-Key`；`cms_interaction_responses.request_key` 列及请求体 `idempotencyKey` 已由迁移 `0008_cms_interaction_request_key_cleanup.sql` 删除，重复参与约束继续由 `repeat_key` 唯一索引和命令回放共同保证。
- 任务中心迁移为 `async_tasks.command_id` 关联触发命令，并以 `dedupe_key` 仅承载内部事件 / 定时任务的业务去重；`async_tasks.idempotency_key` 与 `async_tasks_idem_*` 索引已由迁移 `0009` / `0010` 删除，`POST /api/task-demo/submit` 也迁移为同步命令。
- 领域业务唯一约束、状态机与编号分配仍是长期正确性的权威；命令账本的 TTL 清理不替代领域唯一约束。
- 相关实现位于 `packages/shared/src/core/command.ts`、`packages/server/src/lib/command-kernel/`、`packages/server/src/db/schema/commands.ts`；验证入口包括 `core/command.test.ts`、`lib/command-kernel/*.test.ts`、`lib/data-mask/boundary.test.ts` 与 RLS 迁移门禁。
