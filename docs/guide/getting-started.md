# 快速开始

Zenith Admin 使用 Hono、React 和 PostgreSQL，源码由 pnpm workspace 管理。想先体验界面，可以打开在线 Demo，用 `admin` / `123456` 登录。需要实际的 API、数据库和后台任务时，按下面的步骤启动本地开发环境。[在线 Demo](https://zenith-foundry.github.io/zenith-admin/demo/)

## 1. 安装依赖 {#安装依赖}

需要 Node.js `>=26.15.1 <27`、pnpm `12.30.1`（由根 `package.json` 的 `packageManager` 固定）、PostgreSQL 15 或更高版本，以及 Redis。仓库的开发 Compose 使用 PostgreSQL 16 和 Redis 7。以下命令在仓库根目录执行。

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
```

未安装 pnpm 时，先执行 `npm install --global pnpm@12.30.1`，再用 `pnpm --version` 确认。

## 2. 准备数据库和 Redis

已有本地服务时，创建开发数据库并用实际连接地址填写后端配置。下面以仓库提供的开发 Compose 为例，启动基础设施并创建首次开发使用的后端配置。

::: code-group

```bash [Bash]
docker compose -f docker-compose.dev.yml up -d
cp packages/server/.env.example packages/server/.env
```

```powershell [PowerShell]
docker compose -f docker-compose.dev.yml up -d
Copy-Item packages/server/.env.example packages/server/.env
```

:::

模板中的 `DATABASE_URL` 和 `REDIS_URL` 与开发 Compose 匹配。PostgreSQL 的迁移账号需要能创建 `pg_trgm` 扩展，开发容器已提供具备相应权限的账号。

```dotenv
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/zenith_admin
REDIS_URL=redis://127.0.0.1:6379
```

开发启动默认使用 `NODE_ENV=development`，缺省的 `JWT_SECRET` 和 `FIELD_ENCRYPTION_KEY` 回落到内置开发密钥。Web 端使用仓库自带的 `packages/web/.env.development`，Vite 将 `/api`、WebSocket 和 `/__cms` 预览请求转发到 `http://localhost:3300`。

## 3. 启动应用

```bash
pnpm run dev
```

Server 先应用数据库迁移、执行 seed（种子源码指纹未变化时跳过完整 seed），再启动 `api` 和 `worker` 合一的进程。首次完成 seed 后，后台管理可用 `admin` / `123456` 登录。需要强制重跑 seed 时执行 `pnpm run db:seed`。可以用 API 就绪探针确认服务已连接 PostgreSQL 和 Redis。

| 入口 | 本地地址 |
| --- | --- |
| 管理后台 | `http://localhost:5373/` |
| 会员前台 | `http://localhost:5373/member.html` |
| 移动审批 | `http://localhost:5373/approval.html` |
| API 就绪探针 | `http://localhost:3300/api/health/readyz` |
| Swagger UI | `http://localhost:3300/api/docs` |
| OpenAPI JSON | `http://localhost:3300/api/openapi.json` |

## 接下来

- 联调拆分进程、运行测试或启动文档站，见[本地开发](./development.md)。
- 查找路由、契约、页面和配置，见[项目结构](./project-structure.md)。
- 在本地启动纯前端演示，见[Demo 演示模式](./demo-mode.md)。
- 部署实际环境，见[部署说明](./deployment.md)和[Docker 部署](./docker.md)。
