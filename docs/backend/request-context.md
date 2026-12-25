# 请求上下文与当前用户工具

`packages/server/src/lib/context.ts` 提供身份、审计与链路关联工具。Service 可以读取当前上下文，也可以为明确的业务调用接收身份或归属参数。

## 前提条件

`src/app-core.ts` 依次装配 `requestId()`、`contextStorage()` 和 `requestTraceMiddleware`。管理端通过 `authMiddleware` 写入 `user`，会员端通过 `memberAuthMiddleware` 写入 `member`。需要声明 Hono 环境类型时，从 `lib/context` 引入 `AppEnv`。 [API 认证](./api-conventions.md#认证方式)

## 基础上下文函数

| 接口 | 用法 |
| --- | --- |
| `getCtx()` | 获取 Hono Context，要求当前调用处在 HTTP 请求上下文 |
| `currentUser()` | 获取已认证的管理端身份。无身份时抛错 |
| `currentUserOrNull()` | 允许匿名的调用使用此接口，无身份时返回 `undefined` |
| `runWithCurrentUser(user, fn)` | 在异步作用域内使用已确认的管理端身份。任务和导出运行时可用它还原任务创建者 |

管理端身份包括 `userId`、`username`、`roles`、`tenantId` 和可选的 `viewingTenantId`。凭证相关字段见 `middleware/auth.ts` 的 `JwtPayload`。后台入口复用 Service 时，按任务归属校验当前用户与租户，并显式提供业务操作权限。单独记录审计人时用 `runAsUser(userId, fn)`。

### 请求与后台任务关联

Hono 的 `requestId()` 接收或生成 `X-Request-Id`。请求中间件将同一值设为业务 `correlationId`，并把首层因果引用设为 `request`。任务与领域事件持久化后可继续传递这两个字段。

- `currentCorrelationId()` 和 `runWithCorrelationId(id, fn)` 用于贯穿一次业务操作。
- `currentParentRef()` 和 `runWithParentRef(ref, fn)` 用于关联当前请求、任务或领域事件的直接来源。
- OpenTelemetry 的 `trace_id` 由独立的追踪上下文维护。 [监控与告警](../ops/observability.md) [领域事件](./domain-events.md)

## 会员上下文函数

从 `lib/member-context.ts` 引入会员工具。`currentMember()` 返回已认证的会员身份，缺失时抛错。`currentMemberOrNull()` 允许未认证状态并返回 `undefined`，`currentMemberId()` 读取会员 ID。会员凭证、业务租户与会话状态由会员认证链校验。 [会员认证](../member/index.md#会员认证)

## 角色判断工具（无需 DB）

`currentUserId()`、`currentUsername()` 和 `currentUserRoles()` 读取当前身份。`hasRole(...codes)` 匹配任一角色，`hasAllRoles(...codes)` 要求匹配全部角色。`isSuperAdmin()` 要求平台归属和 `super_admin` 角色，遇到独立的 CMS 开放应用身份时返回 `false`。

## 完整用户详情（需要 DB 查询）

`currentUserDetail()` 读取用户、部门、岗位和角色，用户不存在时返回 `null`。一次调用完成所需关联查询，同一业务步骤多处使用时复用返回值。`hasPosition(...codes)` 判断任一岗位，`isInDepartment(id, true)` 可将目标部门的子孙部门纳入判断。

## 多租户工具（无需 DB）

`currentTenantId()` 读取身份归属，`currentViewingTenantId()` 读取所选视角。`effectiveTenantId()` 提供当前的身份上下文值。写业务查询时由 `lib/tenant.ts` 应用部署模式与平台权限规则。

| 场景 | 工具 |
| --- | --- |
| 按当前用户的租户视角读取业务数据 | `tenantScope(table)`，或显式身份的 `tenantCondition(table, user)` |
| 按当前用户视角确定新增记录的归属 | `currentCreateTenantId()` 或 `getCreateTenantId(user)` |
| 按已有订单、应用或事件的归属查找关联行 | `exactTenantCondition(table.tenantId, tenantId)`，平台归属用 `IS NULL` |
| 写入需要先确定唯一租户的资源 | `requireTenantScopeId(user)`，平台管理员在全租户视角下需先选定租户 |

涉及操作级数据范围时，用 `currentOperationPermissions()` 获取路由门禁通过的权限。后台入口参与同类数据范围计算时可通过 `runWithOperationPermissions()` 提供已经核验的操作权限。 [多租户](./multi-tenant.md) [数据权限](../iam/index.md#数据权限)

HTTP 请求进入后，认证中间件按管理端 / 会员 / 开放平台 / IoT 身份建立对应的数据库 RLS 会话上下文；契约声明 `platformOnly` 的路由由 `platformAdminOnly()` 固定进入 `platform` scope。无请求的后台入口不继承请求上下文，必须显式调用 `withDbScope()` / `withSystemDbScope()`（`db/scope.ts`）。完整规则见 [多租户指南](./multi-tenant.md#postgresql-rls-强制隔离)。

## 其他常用快捷工具

`isAuthenticated()` 检查当前是否有管理端身份。`hasPermission(...codes)` 判断是否具备任一操作权限，读取权限缓存，平台超管可直接通过。CMS 开放 API 使用独立的客户端、站点、栏目与权限上下文，服务层按该范围判定。 [权限与组织](../iam/index.md)

## 审计日志快照

- `setAuditBefore(data)` 与 `setAuditAfter(data)` 记录经过脱敏的前后快照，当前请求之外调用时直接返回。需要对成功返回 `null` 的写操作生成 diff 时，显式提供 after。
- `setAuditSubjects(subjects, tenantId)` 或 `addAuditSubject(subject, tenantId)` 关联有明确租户归属的业务对象，供操作日志和业务时间线使用。
- `runAsUser(userId, fn)` 只覆盖数据库审计字段的写入人。业务身份、运行时权限和租户范围通过各自的上下文处理。 [审计字段写入](./database-operations.md#审计字段写入)

## 完整导入示例

```ts
import { currentUser, currentCorrelationId, setAuditBefore, setAuditAfter } from '../../lib/context';
import { currentMember } from '../../lib/member-context';
import { runAsUser } from '../../lib/audit-context';
import { exactTenantCondition, tenantScope } from '../../lib/tenant';
```

示例导入路径以 `packages/server/src/services/{domain}/` 为起点。根据入口身份和业务读写范围选择所需工具。
