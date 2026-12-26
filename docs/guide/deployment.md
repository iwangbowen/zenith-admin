# 部署说明

源码部署需要准备 PostgreSQL、Redis、Server 进程和 Web 静态站点。仓库也提供由 Compose 管理的部署方式。 [Docker 部署](./docker.md)

## 后端部署

### 安装与配置

工具链要求与本地开发相同。部署时使用目标版本的完整仓库和对应的 lockfile。 [快速开始](./getting-started.md#安装依赖)

```bash
git clone https://github.com/zenith-foundry/zenith-admin.git
cd zenith-admin
git checkout vX.Y.Z
pnpm install --frozen-lockfile
cp packages/server/.env.example packages/server/.env
pnpm run secret:generate
```

在 `packages/server/.env` 中配置运行环境。将生成器输出的两项密钥填入模板，并把示例连接地址和域名替换为部署值。

```dotenv
NODE_ENV=production
ZENITH_ROLES=all
PORT=3300
DATABASE_URL=postgresql://zenith_app:<zenith_app口令>@db.example.com:5432/zenith_admin
DATABASE_MIGRATION_URL=postgresql://zenith_owner:<zenith_owner口令>@db.example.com:5432/zenith_admin
DATABASE_ADMIN_URL=postgresql://zenith_admin:<zenith_admin口令>@db.example.com:5432/zenith_admin
# 首次部署用超级用户创建角色（可执行完移除）；之后由 DBA 维护
DATABASE_BOOTSTRAP_URL=postgresql://postgres:<postgres口令>@db.example.com:5432/zenith_admin
REDIS_URL=redis://:<Redis口令>@redis.example.com:6379/0
JWT_SECRET=<生成的 JWT_SECRET>
FIELD_ENCRYPTION_KEY=<生成的 FIELD_ENCRYPTION_KEY>
PUBLIC_BASE_URL=https://admin.example.com
FRONTEND_BASE_URL=https://admin.example.com
ALLOWED_ORIGINS=https://admin.example.com
REQUEST_BODY_LIMIT=67108864
VITE_DEPLOYMENT_ID=zenith-admin
# OTEL_ENABLED=true
# OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

- `JWT_SECRET` 使用至少 32 字符的随机值。接受同一登录会话的 API 副本需要使用同一签名密钥。`FIELD_ENCRYPTION_KEY` 使用 64 位十六进制值，连接同一个数据库的进程共用它以读取入库密文。
- `PUBLIC_BASE_URL` 用于短链、验真二维码等公开地址，`FRONTEND_BASE_URL` 用于邮件和通知里的前端页面链接。同源部署可设为同一个对外地址。
- OpenTelemetry 默认关闭；设置 `OTEL_ENABLED=true` 后按信号向 Collector 导出 Trace / Metrics / Logs，完整环境变量、采样与异步链路语义见 [OpenTelemetry 观测](../ops/opentelemetry.md)。导出凭证仅存于服务端环境（如 `OTEL_EXPORTER_OTLP_HEADERS`），不进入浏览器构建。
- 数据库迁移需要 `pg_trgm`。涉及 SQL 监控时，在数据库启动配置中预加载 `pg_stat_statements`。业务时区由 `APP_TIME_ZONE` 配置，默认 `Asia/Shanghai`。
- 数据库使用四个角色：`zenith_owner`（迁移 / DDL）、`zenith_app`（运行时，`NOBYPASSRLS`，受 RLS 约束）、`zenith_admin`（备份 / 数据库管理特权运维）、`zenith_readonly`（`NOLOGIN`，仅只读 SQL）。首次部署通过 `DATABASE_BOOTSTRAP_URL`（或 `pnpm run db:migrate` 自动调用 bootstrap、`pnpm run db:bootstrap`）创建角色；角色密码通过 `ZENITH_OWNER_PASSWORD` / `ZENITH_APP_PASSWORD` / `ZENITH_ADMIN_PASSWORD` 注入，不要复用示例默认值。
- `REQUEST_BODY_LIMIT` 与反向代理的请求体限制须容纳一次上传分片和 multipart 开销。后端只采用来自 `TRUSTED_PROXY_CIDRS` 中代理的转发地址来识别客户端 IP。 [IP 访问控制](../backend/ip-access.md)
- CMS 与会员前台共用 Origin 时，Server 的 `VITE_DEPLOYMENT_ID` 应与 Web 构建一致。 [子路径部署与存储隔离](./browser-storage-isolation.md)

### 进程角色

| `ZENITH_ROLES` | 职责 | 默认就绪探针 |
| --- | --- | --- |
| `all` | 单进程提供 API 与后台任务执行 | `http://localhost:3300/api/health/readyz` |
| `api` | HTTP、WebSocket、IoT 和 CMS 接入，向后台队列投递任务 | `http://localhost:3300/api/health/readyz` |
| `worker` | 任务中心、业务 Cron、系统周期任务和后台队列消费 | `http://localhost:3301/readyz` |

生产环境必须显式声明角色。拆分部署时给两类进程分别设置 `ZENITH_ROLES`，让它们连接同一个数据库和 Redis。纯 Worker 的监听端口由 `WORKER_HEALTH_PORT` 控制。进程管理器的停机时限须大于 `SHUTDOWN_GRACE_MS`，默认 API / all 为 15 秒，纯 Worker 为 120 秒。

API 在共享投递通道可用后就绪，可以先接收并持久化任务。没有活跃 Worker 时，API 就绪信息的 `checks.workers` 显示 `degraded`，任务由上线后的 Worker 领取。Worker 完成目录装配、队列校验和执行器绑定后就绪。节点亲和任务由资源所在进程执行。 [系统调度](../backend/cron-jobs.md)

### 迁移与初始化

在启动 API 或 Worker 前，使用部署产物对应的迁移入口准备业务表、pg-boss schema、共享队列和系统调度默认配置。新环境通过 seed 初始化内置数据。源码运行时，从仓库根目录执行以下命令。

```bash
pnpm run db:migrate
pnpm run db:seed
```

seed 初始化内置管理员、菜单、字典和业务种子数据。首次启动后用 `admin` / `123456` 登录并更换初始密码，再开放外部访问。

### 启动后端

源码方式从 Server 工作区启动。生产进程管理器也应使用 `packages/server` 作为工作目录，以便加载该目录的环境文件。

```bash
cd packages/server
pnpm exec tsx src/index.ts
```

运行编译产物时，在部署专用的 checkout 中构建 Shared 和 Server。Web 也需要由此 checkout 构建时，先完成 Web 构建，再运行 `patch-shared-exports.mjs` 将工作区包的导出切换到编译产物。

```bash
pnpm --filter @zenith/shared run build
pnpm --filter @zenith/server run build
node docker/patch-shared-exports.mjs packages/shared
pnpm --filter @zenith/server run start:migrate
(cd packages/server && node dist/db/seed.js)
pnpm --filter @zenith/server start
```

`pnpm --filter @zenith/server start` 直接运行 `dist/index.js`，迁移与 seed 分别执行。GitHub Release 的 Server zip 包含 `dist/`、`drizzle/`、`assets/fonts/`、打包后的 `package.json`（工作区依赖已转为版本范围）与 `pnpm-workspace.yaml` 安装策略，运行时仍需依赖与可供 Node 加载的 `@zenith/shared` 工作区编译产物。 [项目维护](./contributing.md#版本发布)

### 多实例与本地存储

| 数据 | 多实例配置 |
| --- | --- |
| 文件本体 | 默认 `local` 后端使用 `storage/local` 或存储配置中的 `localRootPath`，需要使用同一个共享目录 |
| 分片上传 | 服务端代理上传到 `local`、`kodo` 或 `sftp` 时在 `UPLOAD_TEMP_DIR` 暂存分片，需要共享目录 |
| CMS 静态化 | Worker 写入 `CMS_STATIC_ROOT`，API 读取该目录，需要共享挂载 |
| 对象存储直传 | 浏览器直接上传分片，进度记在数据库。涉及 CFB 校验时，处理完成请求的节点还需要可写且容量充足的临时目录 |

纯 Worker 使用本地存储或生成 CMS 静态文件时，启动自检要求 `STORAGE_SHARED=true`，并实际共享受影响的目录。Compose 已共享 `storage/` 卷。 [文件与存储](../storage/index.md) [CMS 渲染与静态化](../cms/static-and-render.md)

连接池预算按进程累计，需同时考虑业务池（`DATABASE_MAX_CONNECTIONS` 默认 20）、pg-boss、失效监听与 API 进程的 Mastra 连接。PostgreSQL 的连接路径要支持 LISTEN/NOTIFY，才能及时广播配置失效。跨进程 WebSocket 和 IoT 推送使用 Redis pub/sub。 [数据库与迁移](../backend/database.md) [观测体系](../ops/observability.md)

### 维护模式与受控恢复

计划开始、提醒与自动恢复由 Worker 执行 `maintenance-lifecycle` 任务。发布维护计划时，确认 Worker 就绪、调度启用，并通过 `GET /api/maintenance/status` 与实际请求核对生效状态。需要备份或迁移期间暂停写入时，应按部署拓扑控制流量和进程。 [维护模式与恢复命令](../backend/maintenance-mode.md)

### PDF 字体 {#_7-pdf-字体-子集-全量}

报表和审批单在 Server 生成 PDF。源码包含 Noto Sans SC 全量字体，Docker 镜像和 Server 发布包默认携带子集。可用 `pnpm run package:server --pdf-font=full` 打包全量字体，或在 Compose 的 `.env` 中设置 `PDF_FONT=full` 后重建镜像。

服务端依次尝试 `REPORT_PDF_FONT_PATH`、内置全量字体、内置子集及系统字体。确认 CJK 字体是否可用时，查看启动日志中的 `[pdf-font]` 选用记录以及导出时的缺字提示。

## 前端部署

### 构建与配置

同源部署的页面可使用相对 API 路径，由代理将 `/api` 和 `/api/ws` 转发到 Server。源码构建时指定稳定的 `VITE_DEPLOYMENT_ID`。

```bash
VITE_DEPLOYMENT_ID=zenith-admin pnpm run build
```

将 `packages/web/dist/` 作为站点根目录。也可以使用 GitHub Release 的 Web zip，静态文件在 `web/dist/`。发布 zip 附带 `web/precompress.mjs`，部署侧可执行 `node web/precompress.mjs web/dist` 生成预压缩副本。

跨域部署时，在 `packages/web/.env.production.local` 配置 `VITE_API_BASE_URL=https://api.example.com`、`VITE_WS_BASE_URL=wss://api.example.com` 与部署标识，再构建前端。API 与 WebSocket 的基地址在各自的 `/api` 路径之前。后端的 `CORS_ORIGIN` 和 `ALLOWED_ORIGINS` 填写 Web 的 Origin。子路径部署需同时配置静态资源路径与代理路由。 [子路径部署与存储隔离](./browser-storage-isolation.md)

浏览器 OpenTelemetry 默认关闭且 SDK 动态加载。启用时在 `packages/web/.env.production.local` 增加 `VITE_OTEL_ENABLED=true`（默认同源 `/otel` 上报，可用 `VITE_OTEL_ENDPOINT` 覆盖；信号与采样参数见 [OpenTelemetry 观测](../ops/opentelemetry.md)），并重新构建 Web；未配置为 `true` 时构建产物不请求 `/otel`。Electron 渲染端默认使用 `VITE_API_BASE_URL` 对应的 `/otel`，也可显式配置 `VITE_OTEL_ENDPOINT`。

### Nginx 配置要点 {#_2-nginx-配置要点}

以仓库的 `docker/nginx.conf` 为模板，用手动部署的静态目录和 API upstream 替换容器路径和 `api:3300`。

- `/api` 按原路径反代，转发 WebSocket Upgrade 和代理来源头。TLS 终结层启用 HTTPS 与 HTTP/2。
- 启用浏览器 OpenTelemetry 时，将 `/otel/v1/{traces,metrics,logs}` 的 `POST` 请求去掉 `/otel` 前缀转发到 Collector 的 `4318` 端口（如 `http://otel-collector:4318`），并限制方法、请求体大小与来源 IP 限流；浏览器不暴露 Collector 地址与凭证。参考 `docker/nginx.conf`。 [OpenTelemetry 观测](../ops/opentelemetry.md)
- 管理后台前端路由回退到 `index.html`，`member.html` 和 `approval.html` 直接提供对应入口。HTML 使用 `Cache-Control: no-cache, must-revalidate`，带哈希的静态资源可以长缓存。
- `gzip_static on` 可利用预生成的 `.gz`，其余响应按代理配置动态压缩。`.br` 需要支持 Brotli 的 Nginx 模块。
- Mastra Studio 使用 `/studio/` 的静态入口和 `/api/mastra`。CMS 自定义域名站点应在代理层转发给 Server 渲染。 [CMS 渲染与静态化](../cms/static-and-render.md)
- CMS 站点启用会员互动时，站点的公开域名同时提供 Web 构建产物中的 `/member.html` 和 `/assets-member/`，并将 `/api` 与 CMS 页面请求代理给 Server。会员 SPA 与 CMS 页面共用浏览器 Origin 和相同的 `VITE_DEPLOYMENT_ID`，以读取同一会员会话。开发联调从 Web 的 `/__cms/{siteCode}/` 入口访问。

### Mastra Studio

在 Web 构建后执行 `pnpm run build:studio`，静态文件写入 `packages/web/dist/studio/`。Docker Web 镜像构建时会执行同一步骤。生产使用者需登录并具备 `ai:studio:access`，在 Studio 的 Settings → Custom headers 中填写 `Authorization` 请求头。 [Mastra Studio](../ai-platform/studio.md)

## 上线校验

| 检查项 | 验证方法 |
| --- | --- |
| 进程存活、启动和就绪 | API 使用 `/api/health/livez`、`/api/health/startupz`、`/api/health/readyz`。纯 Worker 使用 `/livez`、`/startupz`、`/readyz`。未就绪时对应探针返回 503 |
| 静态站与 API | 从实际访问域名加载三个 Web 入口，完成管理员登录并发起业务查询 |
| Worker 与实时推送 | 提交一项异步作业，检查执行结果与 WebSocket 进度通知 |
| 观测 | 从运维网络访问各进程的 `/metrics`，按 `process_role` 查看指标与相应角色日志。 [观测体系](../ops/observability.md) |

## 更新部署

备份数据库及文件存储后，准备目标版本的服务端与静态产物。安排迁移窗口、执行目标版本的数据库迁移，并按需补齐 seed。启动 API 与 Worker，确认探针就绪后切换前端产物和流量，按上表核对入口、任务与推送。

### 迁移基线重建

重建基线时，先备份数据库并停止写入。在空库执行 `pnpm run db:migrate` 与 `pnpm run db:seed`，按需导入和核对业务数据，再切换连接。 [数据库迁移基线](../backend/database.md#重建基线)
