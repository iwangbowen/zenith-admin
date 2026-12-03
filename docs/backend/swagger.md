# Swagger / OpenAPI 文档

API 进程通过 `@hono/zod-openapi` 从已装配的契约路由生成 OpenAPI 3.1。Server 的校验、Swagger UI、Web 和 MSW 复用同一份 Shared 操作定义。 [API 规范](./api-conventions.md)

## 访问地址

| 入口 | 默认开发地址 | 用途 |
| --- | --- | --- |
| Swagger UI | `http://localhost:3300/api/docs` | 查看并调试当前 API |
| OpenAPI JSON | `http://localhost:3300/api/openapi.json` | 读取或导入当前实例的 Spec |
| Prometheus | `http://localhost:3300/metrics` | 采集进程与运行时指标 |

Swagger UI 和 Spec 入口可直接访问。调试具体操作时，使用相应接口要求的凭证。生产 API 在后台线程预热 Spec，进程缓存 JSON 和 gzip；预热完成前可由首个请求生成。领域测试装配使用独立缓存。

## 非 OpenAPI 运维端点

`GET /metrics` 返回 Prometheus 文本。API 的 `/api/health/livez`、`/api/health/startupz` 和 `/api/health/readyz` 则定义在健康检查契约中，就绪或启动条件未满足时返回 HTTP 503。纯 Worker 的健康端口单独提供探针。 [监控与告警](../ops/observability.md)

## 鉴权方式

| OpenAPI 安全方案 | 使用方式 |
| --- | --- |
| `BearerAuth` | 管理端 access token。Swagger UI 的 **Authorize** 输入 token 本身，UI 自动添加 `Bearer` 前缀 |
| `MemberBearerAuth` | 会员端 access token，通过单独的会员登录获取 |
| `IotDeviceSignature` | 设备签名凭证，按设备接口要求同时传设备身份与时间戳 |
| `OpenGatewayToken` 或 `OpenGatewaySignature` | 开放平台 OAuth2 access token 或网关签名，按操作声明发送凭证 |
| `security: []` | 公开操作，例如验证码、登录和公开版本查询 |

网关与设备接口的真实请求头和签名规则由各自协议定义。 [开放平台](../open-platform/index.md) [物联网](../iot/index.md)

## 导入 Postman / Apifox

在客户端选择 URL 导入，填写目标 API 实例的 `/api/openapi.json` 地址。Spec 中的服务地址为相对根路径 `/`，在客户端环境中设置实际 API 基址，并使用对应入口的凭证调试。

## Spec 维护

1. 在 `packages/shared/src/{domain}/contracts/` 声明操作的方法、路径、输入、响应与 `tags`。实体 schema 通过 `.meta({ id: 'Xxx' })` 命名，字段说明和样例使用 `.meta({ description, example })`。
2. 使用带 `validationHook` 的 `OpenAPIHono` 装配路由。标准资源用 `mountCrud()`，扩展操作用 `defineContractRoute()` 配合 `openapiRoutes()` 注册。域挂载采用 `contract.basePath`。
3. 文件和 SSE 用契约的 `kind` 表达，上传请求体用 `multipart(...)`，额外的业务 HTTP 状态如复用当前成功 schema 可用 `statusResponses`。需另行声明结构的响应通过路由的 `responses` 配置。
4. 部分更新用 `partialForUpdate()` 派生 schema。递归实体用项目的递归 schema 引用方式，确保生成 Spec 时保留稳定组件引用。 [API 参数与响应](./api-conventions.md#参数校验与路由声明)
5. 更新领域和完整 App 的路径快照，检查 Spec 的安全方案、请求体和响应状态。相关用例见 `src/lib/openapi-doc.test.ts` 与 `src/app.contract.test.ts`。 [后端测试](./testing.md#路由快照)

## 接口分组

Swagger UI 按操作的 `tags` 分组，实际组名以运行中的 Spec 为准。需要定位某个分组时，先找到 `routes/{domain}/index.ts` 的挂载，再查看该操作在 Shared 中的契约。已注册领域和独立挂载范围见[功能模块](../product/features.md#路由领域口径)。
