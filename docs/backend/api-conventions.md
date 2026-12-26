# API 规范

API 进程从 `packages/server/src/app.ts` 装配各域，`src/app-core.ts` 负责公共中间件、OpenAPI 和错误处理。常规业务接口挂在 `/api` 下，由 `packages/shared/src/{domain}/contracts/` 定义方法、路径、输入和响应。Server、Web、MSW 与 OpenAPI 使用同一份契约。

## 统一响应格式

成功响应统一由 `okBody(data, message?)` 构造：

```json
{
  "code": 0,
  "message": "success",
  "data": {}
}
```

常规失败由 `errBody(message, code?)` 构造，`code` 与 HTTP 状态一致，`data` 为 `null`。会话吊销可在响应顶层附带 `reason`，未处理异常可附带 `correlationId`。OAuth2 等协议端点使用专用响应。

```json
{
  "code": 404,
  "message": "资源不存在",
  "data": null
}
```

JSON handler 使用 `c.json(okBody(...), 200)` 或 `c.json(errBody(...), status)`。文件和 SSE 响应在契约声明 `kind`，适配器生成相应的媒体类型，handler 返回文件或流。 [Swagger / OpenAPI](./swagger.md)

## 分页返回格式

列表接口返回 `PaginatedResponse<T>`，并放在统一响应的 `data` 字段内：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "list": [],
    "total": 100,
    "page": 1,
    "pageSize": 10
  }
}
```

分页查询参数在契约中用 `paginationQuery.extend({ ... })` 声明，分页响应用 `paginated(xxxSchema)`。默认 `page=1`、`pageSize=10`，`pageSize` 最大 200。Service 层 SQL-builder 查询使用 `withPagination(query.$dynamic(), page, pageSize)`；RQB 查询使用 `pageOffset(page, pageSize)`。

查询参数的 TypeScript 类型只从契约操作派生，不在 service 手写 interface、也不在契约文件逐个导出 `z.infer` 别名：

- Server：`QueryOutputOf<typeof xxxContract.list>`（`@zenith/shared/core`）——解析后输出，`page` / `pageSize` 为必填 `number`，
  `queryEnum` / `entityStatusQuery` 的空串已归一为 `undefined`，与路由 `c.req.valid('query')` 同型，service 里因此不再写 `page = 1` 之类默认值。
- Web：`QueryOf<typeof xxxContract.list>`——客户端视角，带默认值的字段可省略。
- 筛选条件需与导出中心等不带分页的调用方共用时，定义一个 `Omit<QueryOutputOf<…>, 'page' | 'pageSize'>` 的筛选类型。

查询串里的启用 / 禁用状态筛选用 `entityStatusQuery`，其它枚举用 `queryEnum(XXX_VALUES, { dict | options })`（第二参数声明标签来源，前端筛选下拉据此取标签），布尔用 `queryBool()`：三者都把筛选控件清空后发出的空串视为「全部」；`entityStatusSchema` 只用于请求体与实体字段。

## 日期时间格式

所有对外 API 响应和业务日期时间入参统一使用 `YYYY-MM-DD HH:mm:ss`，例如：`2026-03-22 20:09:37`。

- 数据映射、导出和文件时间戳使用 `packages/server/src/lib/datetime.ts` 中的 `formatDateTime()` / `formatNullableDateTime()` / `formatDate()` / `formatFileTimestamp()`。
- 单点时间入参使用 `parseDateTimeInput()`。
- 范围端点使用 `parseDateRangeStart()` / `parseDateRangeEnd()`，或直接使用 `dateRangeConditions()`。
- 路由查询 schema 中的范围端点用 `...dateRangeQuery('说明')`（标准 `startTime` / `endTime`）或 `dateRangeBound('说明', 'start' | 'end')`（自定义键名），接受 `YYYY-MM-DD` 与 `YYYY-MM-DD HH:mm:ss`。
- 业务接口契约不要使用 ISO datetime，数据映射不要直接 `toISOString()`。
- 数据库存储、会话时区与 SQL 写法见[数据库与迁移 → 时间与时区](./database.md#时间与时区)。

## 认证方式

管理端使用 Access Token + Refresh Token：

| Token | 前端存储 Key | 说明 |
| --- | --- | --- |
| Access Token | `zenith_token` | 通过 `Authorization` 请求头传递 |
| Refresh Token | `zenith_refresh_token` | 提交给 `/api/auth/refresh`，成功时更新返回的两枚令牌 |

需要认证的请求携带：

```http
Authorization: Bearer <accessToken>
```

管理端 `authMiddleware` 同时支持以 `zat_` 开头的 API Token。管理员 token 与会员 token 严格隔离：`authMiddleware` 拒绝 `type: 'member'` 的 token，会员接口由 `memberAuthMiddleware` 校验 `type: 'member'`。

表中的存储键是 Web 的逻辑键，浏览器端按部署标识添加命名空间。认证中间件在 Hono 上下文注入身份，Service 用 `currentUser()`、`currentUserOrNull()` 或独立的会员工具读取。 [请求上下文](./request-context.md) [浏览器存储隔离](../guide/browser-storage-isolation.md)

```ts
import { currentUser } from '../lib/context';

const user = currentUser();
```

## 参数校验与路由声明

每个端点由 `@zenith/shared/{业务域}/contracts/` 中的契约操作定义：方法、路径、`params` / `query` / `headers` / `body`
schema 与响应 schema（`headers` 只声明业务请求头，如 `x-client-version`；标准 `Idempotency-Key` 由 `command` 元数据统一推导，认证头由 security 表达）。
标准操作（`list` / `detail` / `create` / `update` / `remove` / `removeBatch`）由 `mountCrud(router, contract, service)`
（`routes/_crud.ts`）按契约派生路由：权限 / 审计取契约操作的 `access` / `audit`，更新 / 删除前的实体快照统一，`DELETE /batch` 先于 `/{id}`；
非标准同步操作用 `defineContractRoute(op, { handler })`（`lib/contract-route.ts`），durable 命令必须用 `defineDurableContractRoute(op, { accept })` 或 `defineAutoDurableContractRoute(op, { prepare? })`；`defineContractRoute` 会拒绝 durable 操作。这些与 `mountCrud` 一样把契约变成 Hono 路由并入参 schema 校验，由 `validationHook` 统一转为标准错误响应。

```json
{
  "code": 400,
  "message": "<Zod 校验错误信息>",
  "data": null
}
```

契约（`packages/shared/src/platform/contracts/xxxs.ts`）：

```ts
import * as z from 'zod';
import { auditFieldsSchema, defineContract, idParam, op, paginated, paginationQuery } from '../../core';
import { createXxxSchema, updateXxxSchema } from '../validation';

export const xxxSchema = z.object({
  id: z.int(),
  name: z.string(),
  ...auditFieldsSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
}).meta({ id: 'Xxx' });
export type Xxx = z.infer<typeof xxxSchema>;

// 每个后台登录令牌操作必须声明 access（权限码 / 'authenticated' / platformOnly），写操作声明 audit；
// 服务端门禁、前端按钮、Demo Mock、OpenAPI 与权限矩阵都从这里读取
export const xxxContract = defineContract('/api/xxxs', {
  list: op.get('/', { access: { permission: 'system:xxx:list' }, query: paginationQuery.extend({ keyword: z.string().optional() }), response: paginated(xxxSchema), summary: 'XXX 列表' }),
  detail: op.get('/{id}', { access: { permission: 'system:xxx:list' }, params: idParam, response: xxxSchema, summary: 'XXX 详情' }),
  create: op.post('/', { access: { permission: 'system:xxx:create' }, audit: '创建 XXX', body: createXxxSchema, response: xxxSchema, summary: '创建 XXX' }),
  update: op.put('/{id}', { access: { permission: 'system:xxx:update' }, audit: '更新 XXX', params: idParam, body: updateXxxSchema, response: xxxSchema, summary: '更新 XXX' }),
  remove: op.delete('/{id}', { access: { permission: 'system:xxx:delete' }, audit: '删除 XXX', params: idParam, summary: '删除 XXX' }),
}, { tags: ['Xxx'], auditModule: 'XXX 管理' });
```

路由（`packages/server/src/routes/platform/xxxs.ts`）：

```ts
import { OpenAPIHono } from '@hono/zod-openapi';
import { xxxContract } from '@zenith/shared/platform';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { createXxx } from '../../services/platform/xxxs.service';

const xxxRouter = new OpenAPIHono({ defaultHook: validationHook });

// 认证 / 权限 / 审计按契约 access / audit 自动装配；限流执行阶段及具名保护按接口限流规范接入
const createXxxRoute = defineContractRoute(xxxContract.create, {
  handler: async (c) => c.json(okBody(await createXxx(c.req.valid('json')), '创建成功'), 200),
});

xxxRouter.openapiRoutes([createXxxRoute] as const);
export default xxxRouter;
```

要点：

- 每个 `OpenAPIHono` 实例传入 `{ defaultHook: validationHook }`。
- 每个路由用命名常量声明，并通过 `router.openapiRoutes([... ] as const)` 统一注册；挂载路径取 `xxxContract.basePath`。
- 后台登录令牌操作通过契约的 `access`、`audit` 与 `feature` 装配门禁。适配层按顺序执行
  `preAuth → authMiddleware → platformAdminOnly（按声明）→ guard（按声明）→ middleware`。领域契约测试和完整 App 测试会对账声明与运行时门禁。
  文档中的 `security` 同样由契约推导：默认 `BearerAuth`，公开接口标 `public: true`（`security: []`），会员前台契约组整组标
  `{ security: 'member-bearer' }`（`MemberBearerAuth`），IoT 设备签名与开放平台网关接口标
  `security: 'device-signature' | 'open-gateway'`（对应 `IotDeviceSignature` / `OpenGatewayToken` + `OpenGatewaySignature`
  安全方案，由 `lib/contract-route.ts` 的 `CONTRACT_SECURITY_SCHEMES` 注册；这些非后台令牌操作的鉴权 / 验签中间件写在路由 `middleware:`）。
  适配层统一生成成功与常用错误响应。有额外业务状态且复用成功响应 schema 时，在契约声明 `statusResponses`，例如就绪探针的 HTTP 503。
- `handler` 内 `c.req.valid('param' | 'query' | 'json')` 与 `c.json(okBody(...), 200)` 均按契约类型检查：
  service 返回值与契约实体不一致时编译失败。
- 路径参数用 `idParam`；自定义路径参数写 `z.object({ code: z.string().meta({ description, example }) })`；
  OpenAPI 元数据一律用 zod 原生 `.meta()`（组件名 `.meta({ id })`）。
- 部分更新（`PUT` / `PATCH`）的请求体 schema 一律用 `partialForUpdate(createXxxSchema)`（`@zenith/shared/core`）派生，
  它会剥离全部 `.default()` 再置为可选：省略的字段表示「保持不变」。禁止直接调用 `.partial()`（Oxlint 封禁），
  契约测试会拒绝任何请求体属性携带 `default` 的 `PUT` / `PATCH` 操作；全量替换 / upsert 端点需在
  `src/app.contract.test.ts` 的整体替换例外清单登记理由。
- 全量集合赋值端点（`PUT /{id}/roles` 等）的集合字段必填，不得 `.default([])`：字段缺失应校验失败而非静默清空。
- 上传接口的请求体用 `multipart(z.object({ file: fileField() }))` 声明，handler 内 `c.req.parseBody()` 读取；
  文件类响应用 `kind: 'excel' | 'csv' | 'file'`。

## Service 层规范

业务逻辑、数据映射、前置校验统一放在 `packages/server/src/services/{业务域}/` 下，目录与 `src/routes/{业务域}/` 对齐。

| 层 | 职责 | 禁止事项 |
| --- | --- | --- |
| route handler | 读取 `c.req.valid()`、调用 service、返回 HTTP 响应、设置必要审计快照 | 直接写业务规则、数据映射、DB 查询 |
| service | 业务规则、数据映射、前置校验、复杂查询、事务、关联写操作；通过 `currentUser()` 获取登录用户 | `c.json()`、直接依赖 Hono `Context`、`console.*` |

标准资源的 Service 由 `defineCrudService(contract, { table, map, notFound, unique, tenant | scope, list, create, update, remove })`
（`lib/crud-service.ts`）生成，类型全部从契约派生，可见范围只声明一次并对读写全部生效；行 → 实体映射用
`entityMapper(xxxSchema, overrides?)` / `pickEntity(xxxSchema, row, overrides?)`（`lib/entity-map.ts`）按契约实体 schema 投影。
常用命名（工厂产物以解构别名导出，显式 Service 沿用同名）：

```ts
export const mapXxx = entityMapper(xxxSchema);
export const xxxService = defineCrudService(xxxContract, { table: xxxs, map: mapXxx, notFound: 'XXX 不存在', list: (q) => ({ where: [...], orderBy: [...] }) });
export const { list: listXxxs, get: getXxx, ensure: ensureXxxExists, create: createXxx, update: updateXxx, remove: deleteXxx } = xxxService;
```

业务错误抛 `HTTPException(statusCode, { message })`，由 `app.onError()` 转为统一 JSON。唯一约束冲突使用 `rethrowPgUniqueViolation(err, message, byConstraint?)` 映射为 400。

## 响应实体 schema（契约单一来源）

响应实体形状定义在契约文件的 `xxxSchema`（`.meta({ id: 'Xxx' })` 即 OpenAPI 组件名），
`type Xxx = z.infer<typeof xxxSchema>` 是前后端共用的实体类型；服务端直接以契约 schema 作为响应 schema，实体只有这一份定义。

- 组件名全局唯一，按「域 + 实体」命名（`CmsContent` / `WikiComment`）。
- 精简变体用 `xxxSchema.pick({...})`，附带关联数据的详情用 `xxxSchema.extend({...})`，各自给独立的 `id`。
- 请求体 schema 在 `validation.ts`（`createXxxSchema` / `updateXxxSchema`），契约只引用不复制。

## 常用错误码

| code | 含义 |
| --- | --- |
| `0` | 成功 |
| `400` | 参数校验失败或业务前置条件不满足 |
| `401` | 未登录、token 无效或会话失效 |
| `403` | 权限不足、账号禁用、功能授权不满足 |
| `404` | 资源不存在 |
| `408` | 请求处理超时（启用 `REQUEST_TIMEOUT_MS` 时） |
| `409` | 并发冲突、乐观锁重试耗尽 |
| `410` | 导出文件等资源已过期 |
| `413` | 请求体超出大小限制（启用 `REQUEST_BODY_LIMIT` 时） |
| `423` | 登录账号被锁定 |
| `429` | 触发接口级限流 |
| `500` | 服务端内部错误 |
| `503` | 服务暂不可用；仅 `X-Zenith-Error: maintenance` 表示维护模式 |

### 限流与服务不可用响应

接口级普通超限或显式封禁返回 HTTP 429，附带秒数形式的 `Retry-After`；正常计数响应提供额度与窗口信息。限流 Redis 故障是否放行由规则的 `failMode` 决定，故障拒绝返回 503 和 `X-Zenith-Error: rate-limit-unavailable`，不能触发全站维护。

维护模式使用独立的 `X-Zenith-Error: maintenance` 标识，并返回 `Cache-Control: no-store` 和 `Retry-After`。
维护状态读取失败返回 503 与 `X-Zenith-Error: maintenance-unavailable`，保留服务不可用语义。
调用方不得仅根据 503 或提示文案推断维护状态；跨域调用所需的退避、额度和分类响应头通过 CORS 暴露。
维护状态、版本冲突和诊断响应见[维护模式](./maintenance-mode.md#响应语义)；限流身份阶段、路由匹配与规则叠加见[接口限流](./rate-limit.md#redis-与-http-响应)。

## 路由组织

- 路由文件位于 `packages/server/src/routes/{业务域}/`，每个文件导出一个子路由器。
- 每个业务域在 `routes/{业务域}/index.ts` 中用 `defineRouteDomain` 声明挂载清单。
- `routes/index.ts` 的 `ROUTE_DOMAINS` 定义域顺序。域内挂载保持 `mounts()` 的顺序。 [路由领域口径](../product/features.md#路由领域口径)
- `createAppWithDomains()` 装配常规 API、`/api/mastra/*`、指标和文档，最后注册各域的 fallback。
- CMS 前台 SSR 等兜底路由放在域的 `fallback()` 中，保证晚于全部 API 与文档路由。
- 增删端点时同步检查领域和完整 App 的 method + path 快照。快照对路径排序去重，调整挂载顺序时按实际请求核对匹配结果。 [后端测试](./testing.md#路由快照)
- 路由文件只为需要在请求中执行的服务函数使用 `lib/lazy-service.ts` 的 `lazyService(() => import(...))` 延迟加载服务模块；仅可包装异步函数，同步映射 / 常量 / 对象保持静态导入，纯类型使用 `import type`。标准 CRUD 仍走 `mountCrud`，handler 内直接取参数并调用服务。

## 数据删除与批量操作规范

- 单条删除：`DELETE /api/resource/{id}`。
- 批量删除：`DELETE /api/resource/batch` 或按领域既有约定使用 `POST /batch-delete`，body 传 `{ ids: number[] }`。
- 批量修改状态：`PUT /api/resource/batch-status`，body 传 `{ ids: number[], status: 'enabled' | 'disabled' }`。
- `DELETE /batch` 必须注册在 `DELETE /{id}` 之前，避免被动态参数捕获。

## 文件上传

标准文件上传由文件域提供。小文件使用 `POST /api/files/upload`（`multipart/form-data`）；大文件使用上传会话与分片接口。文件下载、预览和业务附件关系由 `packages/server/src/routes/files/` 与 `services/files/` 收口。

## 健康检查

| API 路径 | 检查内容 |
| --- | --- |
| `/api/health/livez` | HTTP 进程存活 |
| `/api/health/startupz` | 应用启动完成 |
| `/api/health/readyz` | 应用可接收业务请求 |
| `/api/health` | 诊断摘要，含版本、角色、运行时长和各检查项 |

探针的 `data` 返回 `status`、`ready`、`version`、`roles` 和 `checks`。启动或就绪条件未满足时返回 HTTP 503，仍使用探针数据结构。纯 Worker 通过健康端口提供 `/livez`、`/startupz`、`/readyz`。 [监控与告警](../ops/observability.md)

## Prometheus 指标

`GET /metrics` 返回 Prometheus 文本格式指标，不属于 OpenAPI 文档；设置 `METRICS_TOKEN` 后要求 `Authorization: Bearer <token>`（api 主端口与 worker 探针端口同口径），未设置时生产启动告警。指标来源包括：

- `@hono/prometheus` HTTP RED 指标；
- `prom-client`（npm 别名 `@prometheus-io/client`）默认进程指标，`@hono/prometheus` 与业务指标共用同一注册表；
- `registerZenithMetrics()` 注册的 Zenith 业务 / 系统指标（CPU、内存、HTTP、WebSocket、DB、Redis 等）；Command Kernel 提供 `zenith_command_total{type,mode,status}`、`zenith_command_replayed_total`、`zenith_command_conflict_total`、`zenith_command_in_progress_total`、`zenith_command_timeout_total`、`zenith_command_duration_ms{type,stat}`、`zenith_command_effect_total{status}`、`zenith_command_cleanup_deleted_total` 以及数据库口径的 `zenith_command_backlog`、`zenith_command_oldest_active_seconds`、`zenith_command_effect_pending`、`zenith_command_effect_dead`。

Command 执行日志自动附带 `commandId`（与 `correlationId` 并列）；`GET /api/commands/{id}` 按请求凭证自动解析管理端 / 会员 / 开放平台 / public 作用域，公开命令仅允许查询 `public:` scope。

## OpenTelemetry

服务端以 `OTEL_*` 环境变量控制 Trace / Metrics / Logs 三类信号，均经 OTLP/HTTP 导出到 Collector；默认关闭，首次启用时动态加载 SDK，不进入默认启动模块图。完整采集范围、异步上下文规则、浏览器端配置与部署约束见 [OpenTelemetry 观测](../ops/opentelemetry.md)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OTEL_ENABLED` | 空（自动检测） | 显式 `true` 打开总开关；显式 `false` 强制关闭；未设置时配置任一 endpoint / exporter 自动启用 |
| `OTEL_SERVICE_NAME` | `zenith-admin-server` | 服务名 |
| `OTEL_SERVICE_VERSION` | `npm_package_version` 或 `unknown` | 服务版本 |
| `OTEL_DEPLOYMENT_ENVIRONMENT` | `NODE_ENV` 或 `development` | 部署环境 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | 通用 OTLP/HTTP 基础地址，自动拼接 `/v1/{traces,metrics,logs}` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | 空 | Trace 专用导出地址（原样使用） |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | 空 | Metrics 专用导出地址 |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | 空 | Logs 专用导出地址 |
| `OTEL_TRACES_EXPORTER` | 自动 | `otlp` / `none` |
| `OTEL_METRICS_EXPORTER` | 自动 | `otlp` / `none`；配置 `otlp` 或专用 metrics endpoint 时启用 Metrics |
| `OTEL_LOGS_EXPORTER` | 自动 | `otlp` / `none`；配置 `otlp` 或专用 logs endpoint 时启用 Logs |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | Metrics 导出间隔（毫秒） |
| `OTEL_SHUTDOWN_TIMEOUT_MS` | `10000` | 停机刷新超时（毫秒） |
| `OTEL_EXPORTER_OTLP_HEADERS` | 空 | 导出请求头（鉴权凭证仅保存在服务端） |

`OTEL_ENABLED=true` 时默认启用 Trace；Metrics / Logs 需显式配置对应 exporter 或专用 endpoint。`@hono/otel` 采集请求 Span（附带 `x-request-id`、`user-agent`），全局错误边界在活动 Span 上记录异常与 ERROR 状态；Pino 日志经主线程桥接写入 OTel Logs，pg-boss、postgres-js、`pg`、Redis 与出站 HTTP 的 Span / Metrics 以及账本型 Worker 的持久化 Trace 上下文与 Span Link 规则见 [OpenTelemetry 观测](../ops/opentelemetry.md)。

## 共享约定

- 类型、Zod schema、枚举和常量按域放到 `@zenith/shared/{业务域}` 子路径。
- 禁止从 `@zenith/shared` 根入口导入。
- 种子数据统一从 `@zenith/shared/seed` 导入。

## Server-Timing 性能分析头

`SERVER_TIMING_ENABLED=true` 时，服务端通过 `hono/timing` 为响应附加 `Server-Timing` 头。默认关闭。

```http
Server-Timing: total;dur=45.2;desc="Total Response Time"
```

路由内部可使用 `startTime(c, name)` / `endTime(c, name)` 标记关键阶段。

## 请求防护

服务端在 `createApp()` 中装配以下中间件：

| 能力 | 实现 | 说明 |
| --- | --- | --- |
| Request ID | `hono/request-id` | 为请求设置 `requestId` 上下文 |
| 请求关联 | `requestTraceMiddleware` | 将 Request ID 传入业务 `correlationId`，供任务、事件与通知关联。 [请求上下文](./request-context.md) |
| 安全响应头 | `hono/secure-headers` | API 场景下放开 CORP / COOP / X-Frame-Options 的不适用限制 |
| 压缩 | `hono/compress` | WebSocket、文件、日志流、监控流、AI 流式、公开制品等长连接 / 二进制端点排除 |
| CORS | `hono/cors` | `/api/mastra/*` 仅对 `MASTRA_ALLOWED_ORIGINS` 白名单（开发模式含 localhost）反射 Origin 并允许 credentials，其余路径使用 `CORS_ORIGIN` |
| CSRF | `createCsrfMiddleware` + `hono/csrf` | 来源检查、Bearer 机器调用及协议例外见 [安全 · CSRF](./security.md#安全头、cors、csrf)；拒绝返回明确的 403 文案 |
| Body Limit | `hono/body-limit` | `REQUEST_BODY_LIMIT > 0` 时启用，超限返回 413 |
| Timeout | `hono/timeout` | `REQUEST_TIMEOUT_MS > 0` 时对 `/api/*` 启用，WebSocket / 文件 / DB 管理 / 日志 / 监控流 / AI 流 / 应用发布制品 / `*/export` 排除 |
| IP 访问控制 | `ipAccessMiddleware` | API 接入统一执行黑白名单策略，包含登录、公开 API 与 WebSocket 握手；策略拒绝返回 403，加载失败或策略无效返回 503，详见[IP 访问控制](./ip-access.md) |
| 限流 | `rate-limit.ts` / `lib/rate-limit-stage.ts` | 认证前 IP 防护、认证后身份路径策略与具名业务保护，见[接口限流](./rate-limit.md) |
| 维护模式 | `maintenanceMiddleware` | 对 `/api/*` 生效，按方法与完整模板声明例外，管理恢复与业务通行分离；见[维护模式](./maintenance-mode.md) |
| License 门控 | `licenseFeatureGate` | 挂载继承路由域的 `licensing.feature`；豁免需说明原因，见 [功能授权](./licensing.md) |
