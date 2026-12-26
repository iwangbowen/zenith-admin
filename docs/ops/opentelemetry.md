# OpenTelemetry 观测

Zenith Admin 以 OpenTelemetry 作为统一的可观测性协议，服务端、Worker 与浏览器端均通过 OTLP/HTTP 上报 Trace、Metrics、Logs 三类信号，经 OpenTelemetry Collector 转发到实际后端。默认关闭；启用时动态加载 SDK，不进入默认启动或前端首屏关键路径。

## 架构

```text
Admin / Member / Approval / Electron 渲染端
        │  同源 /otel/v1/{traces,metrics,logs}（OTLP/JSON）
        ▼
Nginx（方法 / 体积 / 限流）或 Vite 开发代理 /otel
        ▼
OpenTelemetry Collector :4318（OTLP/HTTP）
        ▲
Server API / Worker（OTLP/HTTP，动态加载 NodeSDK）
        │
        ▼
Trace 后端 / Prometheus 兼容指标后端 / Logs 后端
```

- 浏览器不直连 Collector，也不接触内网地址或导出凭证；统一经同源 `/otel` 上报。
- 服务端继续支持默认关闭与按信号启用，OTLP/Collector 地址与导出鉴权仅存在于服务端环境。
- Collector 属于可选部署组件：Compose 中以 `observability` profile 提供；也可使用已有 Collector，只需指向相同 OTLP/HTTP 入口。

## 服务端配置

### 开关与环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OTEL_ENABLED` | 空（自动检测） | 显式 `true` 打开总开关；显式 `false` 强制关闭，即使配置了 endpoint / exporter。未设置时，配置了任一 OTLP endpoint / exporter 会自动启用。 |
| `OTEL_SERVICE_NAME` | `zenith-admin-server` | 资源属性 `service.name` |
| `OTEL_SERVICE_VERSION` | `npm_package_version` | 资源属性 `service.version` |
| `OTEL_DEPLOYMENT_ENVIRONMENT` | `NODE_ENV` 或 `development` | 资源属性 `deployment.environment.name` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | 通用 OTLP/HTTP 基础地址（如 `http://otel-collector:4318`），三类信号自动拼接 `/v1/{traces,metrics,logs}` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | 空 | Trace 专用 endpoint；作为专用地址原样使用（不自动追加路径） |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | 空 | Metrics 专用 endpoint |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | 空 | Logs 专用 endpoint |
| `OTEL_TRACES_EXPORTER` | 自动 | `otlp` / `none`；`none` 关闭 Trace 导出 |
| `OTEL_METRICS_EXPORTER` | 自动 | `otlp` / `none`；`otlp` 或配置专用 metrics endpoint 时启用 Metrics |
| `OTEL_LOGS_EXPORTER` | 自动 | `otlp` / `none`；`otlp` 或配置专用 logs endpoint 时启用 Logs |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | Metrics 周期导出间隔（毫秒） |
| `OTEL_SHUTDOWN_TIMEOUT_MS` | `10000` | 停机时 `NodeSDK.shutdown()` 的等待预算（毫秒，范围 500–60000） |
| `OTEL_EXPORTER_OTLP_HEADERS` | 空 | 导出请求头；由 OTLP exporter 原生读取，适合传递后端鉴权凭证 |
| `OTEL_RESOURCE_ATTRIBUTES` | 空 | 额外资源属性；服务端会合并 `zenith.process.role`、`service.instance.id`、`deployment.environment.name`、`service.version` |

启用规则：

- 默认不启用任何信号，不加载 SDK。
- `OTEL_ENABLED=true` 时默认开启 Trace；Metrics / Logs 需要 `OTEL_METRICS_EXPORTER=otlp` / `OTEL_LOGS_EXPORTER=otlp` 或对应专用 endpoint 才启用。
- 未显式设置 `OTEL_ENABLED` 时，配置通用或任一专用 endpoint / exporter 会自动开启；其中 Trace 在配置通用 endpoint 时默认开启，Metrics / Logs 仍需各自 exporter 或专用 endpoint。
- `OTEL_ENABLED=false` 优先级最高。
- 标准 `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` 由 Node SDK 读取用于 Trace 采样。

### 资源属性

每个进程额外注入：

- `zenith.process.role`：`all` / `api` / `worker`
- `service.instance.id`：`hostname:pid`
- `deployment.environment.name`
- `service.version`

## 服务端采集范围

### HTTP 与错误

- `@hono/otel` 为每个请求创建服务端 Span（`METHOD 路由模板`，仅记录匹配后的模板，避免高基数；`url.full` 去除查询串并把数值 / UUID / 长十六进制路径段归一化为 `:id`）。开启 Trace 时采集请求 / 响应头 `x-request-id`、`user-agent`。
- 未处理异常与 5xx `HTTPException` 在请求收尾时由 `@hono/otel` 在服务端 Span 上记录异常事件、ERROR 状态与 `http.error.type`；`app.onError` 继续负责原有异常采集与日志，不再重复写入 Span 异常。
- HTTP Metrics：
  - `@hono/otel` 上报 `http.server.request.duration`（Histogram，单位 `s`）、`http.server.active_requests`（UpDownCounter），并在仅启用 Metrics 时以禁用 Span 模式挂载；
  - `lib/otel-metrics.ts` 仅上报 `http.server.request.count`（Counter，单位 `1`），属性为 `http.request.method`、`http.route`（路由模板）、`http.response.status_code`，避免同名 duration 直方图重复导出。

### Pino 日志桥接

- 主线程 Pino `logMethod`（在参数脱敏之后）把日志写入 OpenTelemetry Logs，同时保留原有本地 NDJSON 文件 / 控制台输出。
- 日志桥接运行在主线程，避免 Pino worker thread transport 丢失 `AsyncLocalStorage` 上下文；记录自动携带当前活动 Span 的 `trace_id` / `span_id`，与 OTel Logs 的 trace correlation 字段一致。
- 单条日志保留前 16 个基础类型元数据属性，字符串值截断至 256（堆栈类字段放宽到 4 KiB），正文截断至 2 KiB；包含 `Error` 时写入异常事件与堆栈。
- Mastra 的 `ZenithMastraLogger` 写入系统 Pino 子 logger，因此 Mastra 日志与异常同样进入该桥接；Mastra 自身观测存储（`mastra` schema）保持独立。

### pg-boss 与异步任务

- pg-boss 配置 `openTelemetry: { enabled: true, propagateContext: true }`。
- 投递入口（任务中心、系统队列、定时任务等）经 `withQueueProducerSpan` 建立生产者父 Span（仅在当前无活动 Span 时创建 `zenith.queue.send`）；pg-boss 自动为作业写入生产者 Span 与 `trace_context`，重试、死信与重放保留上下文。
- Worker 的 pg-boss `process` Consumer Span 作为作业处理 Span 的父级；pg-boss 原生上报 `messaging.*` 与 `pgboss.queue.jobs` 指标。
- 异步上下文优先级：
  - **直接队列作业**（如任务中心 `async_tasks`、渲染任务等）：优先保留 pg-boss `process` Span 作为父级；业务行持久化的 `trace_parent` / `trace_state` 仅在没有活动 Span 时作为 fallback。
  - **账本型 Worker**（领域事件 `event_outbox`、工作流 `workflow_jobs`、通知 `notification_outbox`、命令副作用 `command_effects`、应用 Webhook `app_webhook_deliveries`）：从业务行恢复原始业务 Trace 作为父级，并通过 Span Link 关联本次触发的 Worker Span（如 `zenith.scheduler.task`）。领域事件批量消费者使用一个批次 Span 恢复业务 Trace，同时以 Link 关联同批其他来源 Trace 与触发 Span。
  - 定时任务 / 系统调度任务边界使用 `zenith.cron.job`、`zenith.scheduler.task` 等 Span 标记执行。
- 任务提交、Webhook 投递、通知入队与命令副作用写入时，将当前活动 W3C Trace Context 持久化到相应账本行的 `trace_parent` / `trace_state` 列。

### 数据库与 Redis

- 主业务库（postgres-js）通过公共查询 wrapper 在 `then()` 执行阶段记录 `db.query <operation>` Span：
  - 仅在存在有效活动父 Span 且开启 Trace 时创建；
  - 属性仅包含 `db.system=postgresql`、`db.operation`（小写 SQL 操作）与 `db.sql.table`（表名），不记录 SQL 参数与原始语句；
  - 失败时仅记录通用错误类型与 PostgreSQL 错误码，不携带可能包含参数值的原始错误文案。
- `pg` 驱动（pg-boss 等）使用 `PgInstrumentation({ requireParentSpan: true })`，仅在已有父 Span 时创建数据库 Span，过滤连接池轮询等无父级查询；关闭 enhanced database reporting，并在导出前移除 `db.query.text`、`db.statement`、`db.postgresql.values`，同时将数据库 Span 的失败状态脱敏为通用错误文案，不携带原始 SQL 文本与参数。
- Redis 通过项目内 `sendCommand` 包装在存在活动 Span 时记录 `redis <command>` Span，属性为 `db.system=redis`、`db.operation`（小写命令名）、`db.namespace`（客户端实际 DB 编号）；不记录 key / value。

### 出站 HTTP 与 Undici

- `UndiciInstrumentation` 为 Undici / fetch 出站请求创建客户端 Span，并自动注入该 CLIENT Span 的 W3C `traceparent`；业务代码与 `lib/http-client.ts` 不再手工重复注入，避免请求头中出现多个 `traceparent`。
- 忽略发往 Collector 自身 OTLP endpoint 的请求，避免自激追踪。
- 使用 W3C Trace Context 传播，不默认启用 Baggage。

## 浏览器端配置与采集

浏览器端使用独立的动态加载块（`@/lib/telemetry/runtime`），由环境变量控制；未开启时不加载任何 OpenTelemetry 模块，不影响首屏关键路径。

### 构建环境变量（`VITE_*`）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `VITE_OTEL_ENABLED` | `false` | 总开关；必须显式设为 `true` 才启用浏览器遥测 |
| `VITE_OTEL_ENDPOINT` | `/otel` | OTLP/HTTP 基础地址；默认同源 `/otel`，会自动拼接 `/v1/{traces,metrics,logs}`。Electron `file://` 且显式配置了 `VITE_API_BASE_URL` 时默认回退为 `${API 基址}/otel`；也可显式设为绝对地址 |
| `VITE_OTEL_TRACES_ENABLED` | `true`（总开关开启后） | 是否启用 Trace |
| `VITE_OTEL_METRICS_ENABLED` | `true`（总开关开启后） | 是否启用 Metrics |
| `VITE_OTEL_LOGS_ENABLED` | `true`（总开关开启后） | 是否启用 Logs |
| `VITE_OTEL_SERVICE_NAME` | `zenith-web` | 浏览器资源 `service.name` |
| `VITE_OTEL_SERVICE_VERSION` | `VITE_APP_VERSION` 或 `0.0.0` | 浏览器资源 `service.version` |
| `VITE_OTEL_DEPLOYMENT_ENVIRONMENT` | `VITE_ANALYTICS_ENVIRONMENT`，否则按构建模式取 `production` / `development` | 资源 `deployment.environment.name` |
| `VITE_OTEL_TRACE_SAMPLE_RATE` | `1` | Trace 根采样率（0–1）；子 Span 遵循父级采样决策 |
| `VITE_OTEL_METRIC_EXPORT_INTERVAL` | `10000` | Metrics 周期导出间隔（毫秒，1000–300000） |
| `VITE_OTEL_LOG_FLUSH_DELAY` | `2000` | Logs 周期刷新间隔（毫秒，250–30000） |
| `VITE_OTEL_PROXY_TARGET` | `http://127.0.0.1:4318` | 仅 Vite 开发服务器使用；把同源 `/otel/*` 代理到 Collector |

浏览器资源属性还包括：

- `service.instance.id`：按部署标识保存在会话存储中的实例 ID
- `zenith.entry`：`admin` / `member` / `approval`
- `zenith.runtime`：`web` / `electron`
- `zenith.deployment.id`：`VITE_DEPLOYMENT_ID`

### 三个入口与 Electron

- 管理端（`main.tsx` → `admin`）、会员端（`main-member.tsx` → `member`）、移动审批（`main-approval.tsx` → `approval`）在渲染前初始化遥测；三个入口各自注册路由 Span 监听。
- Electron 渲染端复用 Web 构建产物，通过 `window.electronAPI.isElectron` 标记 `zenith.runtime=electron`；默认从 `VITE_API_BASE_URL` 同源 `/otel` 上报，或通过 `VITE_OTEL_ENDPOINT` 指定。
- 管理端全局错误由 `useGlobalErrorHandler` 与 `utils/error-reporter.ts` 统一接入；会员端、审批端启用运行时全局 `error` / `unhandledrejection` 监听；`PageErrorBoundary` 捕获的 React 渲染错误在三个入口都直接上报。

### Trace

- 使用 `WebTracerProvider` + `BatchSpanProcessor`，通过自定义轻量 OTLP/JSON exporter 上报，不依赖与 `@opentelemetry/api@1.9.1` 版本不匹配的浏览器 exporter 包。
- 全局 `fetch` 包装：
  - 为请求注入 `traceparent`（及存在的 `tracestate`），不覆盖调用方已设置的值；
  - 创建 `METHOD /规范化路径` CLIENT Span：数值 / UUID / 长十六进制的路径段归一化为 `:id`，不记录查询参数；属性包含 `http.request.method`、`url.path`、`url.scheme`、`server.address`、`http.response.status_code`、`error.type`、`http.request.aborted`；
  - 5xx 响应标记 Span ERROR 并写错误日志；网络异常记录异常事件 / ERROR 状态并写错误日志；`AbortError` 只标记 `http.request.aborted`，不产生错误日志与错误计数；
  - 忽略 `/otel/*`、`/api/analytics*`、`/api/frontend-errors`、`/api/public/cms/telemetry` 以及配置的 OTLP endpoint，避免自激与噪声。
- 路由 Span：订阅 TanStack Router 的 `onBeforeNavigate` / `onResolved`（仅处理 `pathChanged !== false` 的导航），Span 名形如 `route /users/$id`，属性 `frontend.route`（路由模板）与 `frontend.navigation.duration_ms`；导航期间发起的 `fetch` 以该路由 Span 为父级。
- Span 数量与属性有上限：属性数量 32、值长度 256、事件 16、Link 8；批量导出延迟 3 秒，页面隐藏或卸载时刷新 Trace、Metrics 与 Logs。

### Metrics

浏览器 Metrics 以 OTLP/JSON 直接批量上报（累计口径），按 `VITE_OTEL_METRIC_EXPORT_INTERVAL` 周期发送，页面隐藏 / `pagehide` 时 keepalive 刷新：

| 指标 | 类型 | 单位 | 属性 | 说明 |
| --- | --- | --- | --- | --- |
| `web.vitals.lcp` | Gauge | `ms` | 无 | LCP，变化时上报最新值 |
| `web.vitals.cls` | Gauge | `1` | 无 | CLS，变化时上报最新值 |
| `web.vitals.inp` | Gauge | `ms` | 无 | INP，变化时上报最新值 |
| `web.vitals.fcp` | Gauge | `ms` | 无 | FCP |
| `web.vitals.ttfb` | Gauge | `ms` | 无 | TTFB |
| `http.client.request.duration` | Histogram | `s` | `http.request.method`、`url.path`、`http.response.status_code`、`error.type`（可选） | 浏览器 fetch 耗时 |
| `frontend.route.duration` | Histogram | `s` | `frontend.route` | 客户端路由导航耗时 |
| `frontend.error.count` | Sum（monotonic） | `1` | `error.type`、`frontend.error.level` | 前端错误计数（同时包含 HTTP 5xx / 网络失败口径） |

聚合器对 gauge 在每次导出后清空；计数器与直方图按累计口径持续携带起始时间，仅在发生新更新时发送。

### Logs 与错误采集

- 浏览器日志仅上报错误级记录（`ERROR` / 警告类 `WARN`），最多排队 100 条，单条正文 2 KiB、属性 16 个、普通值 256 字节，异常堆栈放宽到 4 KiB。
- 错误采集：
  - 在 `frontend.error` Span 上记录 `error.type`、`frontend.error.level`、`code.filepath`、`code.lineno` / `code.colno` 与异常事件；
  - 写关联 LogRecord 携带本次 Span 的 `traceId` / `spanId`；
  - 增加 `frontend.error.count`；
  - 相同 `type + message + sourceUrl + lineNo + colNo` 5 秒内去重。
- 脱敏：错误文本与堆栈在写入前移除 URL 查询串 / 片段、用户凭证、Bearer / Basic 凭证、JWT、`password` / `token` / `secret` / `api_key` 赋值、邮箱与手机号；URL 仅保留 `origin + pathname`。不上报请求体、表单输入或认证头。
- 前端错误不再触发额外 fetch 追踪；原有 analytics-sdk 的前端错误入库与重放链路保持不变。

## 部署

### Docker Compose

- 启用可选 Collector：

```bash
docker compose --profile observability up -d
```

- `otel-collector` 使用 [docker/otel/collector.yaml](../../docker/otel/collector.yaml)，默认以 `debug` exporter 输出三类信号便于本地验证；生产将 `exporters` 与 `service.pipelines` 替换为实际的 Trace / Prometheus 兼容 / Logs 后端。
- Collector 端口默认仅绑定 `127.0.0.1`：`4318`（OTLP/HTTP）、`4317`（OTLP/gRPC）、`13133`（健康检查）。
- Server API / Worker 默认 `OTEL_ENABLED=false`；在 `.env` 中设置 `OTEL_ENABLED=true` 后，Compose 注入 `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318` 及三个 `OTEL_*_EXPORTER=otlp`。
- Web 浏览器端在 `packages/web/.env.production.local` 中设置 `VITE_OTEL_ENABLED=true`（其余 `VITE_OTEL_*` 按需），重新构建 Web 镜像后生效。

### Nginx `/otel` 代理

`docker/nginx.conf` 提供受限转发：

- 仅匹配 `POST /otel/v1/{traces,metrics,logs}`，其它方法返回 405，其它路径返回 404 / 不转发；
- 请求体限制 1 MiB，超时 5s / 10s，按来源 IP `10r/s`、突发 40 限流；
- 去掉 `/otel` 前缀后转发到 `http://otel-collector:4318/v1/...`；
- 使用 Docker 内置 DNS 延迟解析上游，Collector 未启动时只影响 `/otel` 路径，不影响 Nginx 启动与静态站 / API；
- 响应头 `Cache-Control: no-store`。

自建 Nginx 需等效转发 `/otel/v1/{traces,metrics,logs}` 到 Collector，并保留方法、体积与限流约束；浏览器不直接访问 Collector，也不在浏览器侧配置导出凭证。

## 本地验证

1. 启动 Collector（任选 Docker 或本机 Collector）：

```bash
docker compose --profile observability up -d
docker compose --profile observability logs -f otel-collector
```

2. 启动启用三类信号的服务端与浏览器遥测：

```bash
OTEL_ENABLED=true \
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 \
OTEL_METRICS_EXPORTER=otlp \
OTEL_LOGS_EXPORTER=otlp \
OTEL_METRIC_EXPORT_INTERVAL=5000 \
pnpm run dev
```

Web 开发模式设置 `VITE_OTEL_ENABLED=true`；Vite 会把 `/otel/*` 代理到 `VITE_OTEL_PROXY_TARGET`（默认 `http://127.0.0.1:4318`）。

3. 观察 Collector 输出验证：

- 访问 API 页面：浏览器路由 Span → fetch CLIENT Span → 服务端 HTTP Span → DB / Redis Span 连续同一 Trace；
- 触发一次前端异常：出现 `frontend.error` Span、带相同 `traceId` / `spanId` 的 `ERROR` 日志与 `frontend.error.count`；
- 等待指标周期：出现 `http.server.request.duration` / `http.server.request.count`、`http.client.request.duration`、`frontend.route.duration` 与 `web.vitals.*`；
- 触发异步任务 / 事件 / 通知：pg-boss `process` 或账本 Worker Span 通过父子关系或 Span Link 关联到原始请求 Trace；
- 服务端 `logger` 日志写入 Collector 后与活动 Span 的 `trace_id` / `span_id` 对齐。

浏览器实际验证时建议同时检查 Network 面板：`/otel/v1/traces`、`/otel/v1/metrics`、`/otel/v1/logs` 请求体为 OTLP/JSON，且 API 请求头包含 `traceparent`。
