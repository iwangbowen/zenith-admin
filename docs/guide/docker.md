# Docker 部署

仓库的 `docker-compose.yml` 构建 Server 和 Web 镜像，并启动 PostgreSQL、Redis、一次性迁移、API、Worker 与 Nginx。需要 Docker Engine 和 Docker Compose v2 或更新版本。

## 配置运行环境

在仓库根目录复制 `.env.docker`，生成并填入 `JWT_SECRET`、`FIELD_ENCRYPTION_KEY`、`POSTGRES_PASSWORD` 与 `REDIS_PASSWORD`。使用仓库的生成器前先安装工作区依赖。 [快速开始](./getting-started.md)

```bash
cp .env.docker .env
pnpm run secret:generate --docker
```

| 常用运行配置 | 默认值或用法 |
| --- | --- |
| `WEB_PORT` | `80`，Nginx 对外端口 |
| `API_BIND` / `API_PORT` | `127.0.0.1` / `3300`，供宿主机本地访问 API |
| `REDIS_URL` | 使用 Compose 自带的 Redis，可整体指定外部连接串 |
| `ALLOWED_ORIGINS` / `CORS_ORIGIN` | 按实际前端 Origin 设置 CSRF 和 CORS 来源 |
| `APP_TIME_ZONE` | `Asia/Shanghai`，Compose 同时用该值设置容器的 `TZ` |
| `TAG` | `latest`，本地 Server 和 Web 镜像的标签 |
| `OTEL_ENABLED` | `false`，设为 `true` 后 Server 与 Worker 向 Compose Collector 导出三类信号 |
| `PDF_FONT` | 镜像构建参数，`subset` 为默认 CJK 字体子集，`full` 为全量。 [PDF 字体](./deployment.md#_7-pdf-字体-子集-全量) |

根 `.env` 为 Compose 插值提供值。需要 `PUBLIC_BASE_URL`、`FRONTEND_BASE_URL`、`TRUSTED_PROXY_CIDRS` 或其他 Server 参数时，用 Compose 覆盖文件将所需变量传入对应服务的 `environment`。同源 CMS 和会员前台还需在 Server 服务中使用与前端构建一致的 `VITE_DEPLOYMENT_ID`。 [服务端配置](./deployment.md#安装与配置) OpenTelemetry 的 `OTEL_*` 变量说明见 [OpenTelemetry 观测](../ops/opentelemetry.md)。

## 配置 Web 镜像构建

当前 Dockerfile 在共享的构建阶段编译 Web，Vite 需要读取 `VITE_DEPLOYMENT_ID`。在部署用的构建目录里创建 `packages/web/.env.production.local`，只写公开的前端配置。

```dotenv
VITE_DEPLOYMENT_ID=zenith-admin
# 浏览器 OpenTelemetry 可选：启用后经同源 /otel 转发到 Collector
# VITE_OTEL_ENABLED=true
# VITE_OTEL_ENDPOINT=/otel
```

Docker 构建上下文默认排除环境文件。在该构建目录的 `.dockerignore` 末尾加入这一个文件的例外，确保它随 `packages/web` 被复制到构建阶段。数据库连接和密钥继续保存在根 `.env` 中。

```text
!packages/web/.env.production.local
```

## 首次启动

先构建镜像、启动基础设施并初始化数据库，再启动应用服务。

```bash
docker compose config --quiet
docker compose build
docker compose up -d postgres redis
docker compose run --rm migrate
docker compose run --rm migrate node dist/db/seed.js
docker compose up -d
docker compose ps -a
```

`migrate` 成功退出后 API 和 Worker 才会启动，Web 服务等待 API 健康检查通过。通过 `http://localhost/` 访问管理后台，用 seed 创建的 `admin` / `123456` 登录，更换初始密码后再开放外部访问。

| 入口 | 默认地址 |
| --- | --- |
| 会员前台 | `http://localhost/member.html` |
| 移动审批 | `http://localhost/approval.html` |
| API 就绪探针 | `http://localhost/api/health/readyz` |
| Mastra Studio | `http://localhost/studio/` |

## 服务与存储

| 服务 | 职责 |
| --- | --- |
| `postgres` | `postgres:16-alpine`，预加载 `pg_stat_statements`，数据库持久化在 `postgres_data` |
| `redis` | `redis:7-alpine`，使用口令与 AOF，数据持久化在 `redis_data` |
| `migrate` | 使用 Server 镜像执行 `node dist/db/migrate.js` |
| `api` | 使用 Server 镜像、角色为 `api`，通过 `/api/health/readyz` 检查就绪 |
| `worker` | 使用 Server 镜像、角色为 `worker`，通过容器内 `3301/readyz` 检查就绪 |
| `web` | Nginx 静态站，向 API 转发 `/api` 与 WebSocket，向 Collector 转发 `/otel/v1/*` |
| `otel-collector` | 可选（`observability` profile）：OTLP/HTTP `4318`、gRPC `4317`、健康检查 `13133` |

API 和 Worker 以 `node` 用户运行，共享 `api_storage`（本地文件、上传暂存及 CMS 静态化产物）和 `server_logs`。Worker 声明 `STORAGE_SHARED=true`，默认停机等待 130 秒，大于 `WORKER_SHUTDOWN_GRACE_MS` 的默认 120 秒。

通过 `--scale worker=3` 可增加 Worker 副本。API 默认使用固定的宿主机端口，多副本部署需要用覆盖配置调整端口发布，并让前置代理发现各副本。单机合并运行时，`api` 承担 `all` 角色，Worker 服务的副本数为 0。

```bash
docker compose -f docker-compose.yml -f docker-compose.single.yml up -d
```

宿主机需要直接访问 PostgreSQL 或 Redis 时，叠加排障配置，把对应端口绑定到回环地址。端口可通过 `POSTGRES_PORT` 和 `REDIS_PORT` 调整。

```bash
docker compose -f docker-compose.yml -f docker-compose.debug.yml up -d
```

## OpenTelemetry Collector

默认 Compose 不启动 Collector。需要本地或单机观测时启用 `observability` profile：

```bash
docker compose --profile observability up -d
```

`otel-collector` 使用 [docker/otel/collector.yaml](../../docker/otel/collector.yaml)，默认以 `debug` exporter 输出 Trace / Metrics / Logs；生产将该文件的 `exporters` 与 `service.pipelines` 替换为实际观测后端。端口仅绑定 `127.0.0.1`。在 `.env` 设置 `OTEL_ENABLED=true` 后，Compose 会把 `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318` 与三类 `OTEL_*_EXPORTER=otlp` 注入 Server / Worker；浏览器构建开启 `VITE_OTEL_ENABLED=true` 后经 Nginx 同源 `/otel` 上报。Nginx 仅允许 `POST /otel/v1/{traces,metrics,logs}`，限制 1 MiB 请求体与按 IP 限流，Collector 未启动时仅 `/otel` 返回 502。 [OpenTelemetry 观测](../ops/opentelemetry.md)

## Nginx 行为

`docker/nginx.conf` 在容器内监听 HTTP 80，代理 `/api` 与 WebSocket，托管三个 Web 入口和 `/studio/`，并可选转发浏览器 `/otel` 上报。管理后台路由回退到 `index.html`。对外部署时，可在前置 TLS 代理上启用 HTTPS 和 HTTP/2。

入口 HTML 要求重新验证。静态资源使用长期缓存，响应优先使用构建生成的 `.gz` 副本。启用 PWA 时，为 Service Worker 和 Manifest 设置单独的缓存策略。页面默认使用同源帧保护，公开仪表盘嵌入路径 `/public/report/` 的访问来源由报表配置控制。 [PWA 部署](./pwa.md) [公开嵌入](../report/sharing.md)

## 日常操作

```bash
docker compose logs -f api worker
docker compose exec worker wget -qO- http://localhost:3301/readyz
docker compose run --rm migrate
docker compose up -d --scale worker=3
docker compose down
```

`docker compose down` 会保留命名卷。更新部署前，备份 `api_storage` 中的业务文件，并从数据库容器导出 PostgreSQL 数据。

```bash
docker compose exec -T postgres pg_dump -U postgres -d zenith_admin > zenith_admin.sql
```

在目标版本执行 `docker compose build`、`docker compose up -d`，检查迁移退出状态、API 和 Worker 的就绪状态，并按需执行 seed 补齐内置数据。

本地源码开发用 `docker-compose.dev.yml` 启动独立的 PostgreSQL 与 Redis。 [快速开始](./getting-started.md)
