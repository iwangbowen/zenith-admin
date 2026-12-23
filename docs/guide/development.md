# 本地开发

依赖和开发库的准备步骤见[快速开始](./getting-started.md)。除非另有说明，命令从仓库根目录执行。

## 启动与调试

| 命令 | 用途 |
| --- | --- |
| `pnpm run dev` | 启动 Vite 和单个 Server 进程，Server 默认同时承担 `api` 与 `worker` |
| `pnpm run dev:split` | 启动 Vite、独立的 API 与 Worker，适合验证任务执行、跨进程 WebSocket 与探针 |
| `pnpm run dev:server` | 仅启动 Server，先迁移并按需 seed，再用 esbuild 预打包并监听源码变化启动 |
| `pnpm run dev:web` | 仅启动 Vite，默认端口 `5373` |
| `pnpm run dev:studio` | 启动 Mastra Studio，默认端口 `5380`，连接 `3300` 上的 `/api/mastra` |
| `pnpm run dev:demo` | 用 Vite Demo 模式启动 Web。 [Demo 演示模式](./demo-mode.md) |
| `pnpm run dev:electron` | 启动 Vite 与 Electron。 [Electron 桌面客户端](./electron.md) |

开发时可在 `packages/web/.env.development.local` 覆盖 `VITE_PORT` 和 `VITE_API_PROXY_TARGET`。后者仅由 Vite 开发服务器读取。改动后端监听端口时同步调整代理地址。

VS Code 的 `.vscode/launch.json` 提供 `Debug: Server`、`Debug: Full Stack` 和 `Debug: Split (api + worker + Web)` 等配置。Windows 上直接运行开发脚本时会清理 Auto Attach 的调试器变量，以便使用 Web 终端。

## 数据库命令

```bash
pnpm run db:generate   # 根据 Server schema 生成迁移
pnpm run db:migrate    # 应用业务 schema 并准备共享调度基础设施
pnpm run db:seed       # 强制写入内置管理员、菜单、字典及各业务域种子数据
```

开发进程启动时会执行迁移并按源码指纹检查 seed，请将 `packages/server/.env` 指向本次开发使用的数据库。seed 源码未变化时跳过完整 seed；需要强制重跑使用 `pnpm run db:seed`。Server 开发运行由 `packages/server/scripts/dev.mjs` 使用 esbuild 预打包到 `packages/server/.dev/`（已忽略）后由 node 执行并监听重建。迁移结构、扩展依赖与 seed 维护见[数据库与迁移](../backend/database.md)。

## 构建

根 `build` 依次构建 `shared`、`analytics-sdk`、`server` 和 `web`。Web 的生产与 Demo 构建都需要 `VITE_DEPLOYMENT_ID`，示例使用 `local` 进行本机验证。实际部署需要使用该环境的稳定标识。见[子路径部署与存储隔离](./browser-storage-isolation.md)。

::: code-group

```bash [Bash]
VITE_DEPLOYMENT_ID=local pnpm run build
```

```powershell [PowerShell]
$env:VITE_DEPLOYMENT_ID = 'local'
pnpm run build
```

:::

Web 产物位于 `packages/web/dist/`，可通过 `pnpm --filter @zenith/web run preview` 本地预览。生产构建与 Demo 构建都会写入该目录，依次执行。Mastra Studio 静态资源用 `pnpm run build:studio` 加到 Web 产物中。桌面安装包的命令见[构建安装包](./electron.md#构建安装包)。

## TypeScript 工具链

工作区的编译与类型检查使用 `tsrs`（TypeScript 7.1.2 的 Rust 移植），版本精确固定在 `7.1.0`。`pnpm run build` 中的编译步骤执行 `tsrs` / `tsrs -b`，Server 的契约和岛屿检查执行 `tsrs -p tsconfig.typecheck.json` 与 `tsrs -p tsconfig.islands.json`。`packages/electron` 的 `dev` 脚本继续使用 `tsc --watch` 监听主进程，构建脚本使用 `tsrs`；`typescript@^7.1.2` 依赖因此保留。

`tsrs` 默认遵循 TypeScript 7.1.2 的检查行为，CI 和权威构建使用默认模式。需要本地性能优化时可使用 `tsrs --fast` 或设置 `TSRS_FAST=1`；`--fast` 与默认模式的增量缓存互不兼容，切换模式后的首次构建会重新检查。

## 编辑器

VS Code 安装 TypeScript 7 原生预览扩展（`TypeScriptTeam.native-preview`）并信任工作区后，使用仓库的 `.vscode/settings.json` 启用原生语言服务。Windows 的 `js/ts.tsdk.path` 指向 `./node_modules/@tsrs/win32-x64`（由根 `optionalDependencies` 安装），macOS / Linux 将其覆盖为 `./node_modules/tsrs/tsdk`。其它编辑器通过 `tsrs --lsp -stdio` 接入。

## 代码与产物检查

| 命令 | 检查范围 |
| --- | --- |
| `pnpm run lint` | Shared、Server、Analytics SDK 和 Web。Oxlint 启用 `--type-aware`，类型感知规则由 `tsrs-lint` 后端执行，告警以 warning 输出且不阻塞命令；Server 同时执行 `verify-layers` 与契约 / 岛屿类型检查，Web 同时执行 Stylelint |
| `pnpm run format` / `pnpm run format:check` | 使用 oxfmt 格式化 / 检查本次变更文件（相对 `HEAD`，或通过 `--base <ref>` 指定基线）。存量代码尚未全量迁移，新增与修改文件按增量接入 |
| `pnpm run format:all` / `pnpm run format:all:check` | 使用 oxfmt 格式化 / 检查全仓文件（忽略规则见 `.oxfmtrc.json`）。大范围格式化前注意文件行数门禁 |
| `pnpm test` | Shared、Server 和 Web 的全量测试 |
| `pnpm run test:shared` / `pnpm run test:server` / `pnpm run test:web` | 只运行对应工作区的测试 |
| `pnpm run test:server:domain identity` | Identity 领域用例、关联跨域组和领域契约 |
| `pnpm run test:server:affected --base origin/master --dry-run` | 查看 Server 受影响的测试计划。去掉 `--dry-run` 执行计划 |
| `pnpm run test:server:graph` | 校验 Server 测试选择器与分片 |
| `pnpm run verify:split` | 使用隔离 PostgreSQL 数据库和独立 Redis 键前缀，验证 API 先就绪、两个 Worker 上线后任务只执行一次 |
| `pnpm --filter @zenith/server run verify:split --compiled` | 对 Shared、Analytics SDK 和 Server 编译产物运行同一验证，执行前需构建这三个工作区 |
| `pnpm --filter @zenith/web run check:bundle` | 检查 Web 构建产物的包体预算与预览依赖边界 |

拆分验证使用本地 PostgreSQL 与 Redis，数据库账号需要创建临时库的权限。脚本会迁移、初始化并清理该临时库。

测试归属、夹具与快照见[后端测试](../backend/testing.md)。Web 的分包规则、预算与分析命令见[打包与首屏性能](../frontend/bundle-performance.md)。

## 修改业务模块

1. 在 `packages/shared/src/{domain}/contracts/` 定义或更新操作契约，使用对应领域的校验 schema。
2. 用 Server 路由绑定契约，在 Service 中维护业务规则与事务。涉及持久化结构时同步 schema 和迁移。
3. Web 通过域查询 hooks 或契约调用层访问 API。涉及菜单和权限时检查 Shared seed。
4. 对提供 Demo 的功能同步更新 MSW handler，按改动范围执行测试，更新受影响的使用文档。

实施规则见仓库中的 `AGENTS.md`、`.agents/skills/zenith/SKILL.md` 和该技能的两份约束文件。目录、请求和缓存入口见[项目结构](./project-structure.md)与[前端数据获取](../frontend/data-fetching.md)。

## 文档站

```bash
pnpm run docs:dev       # http://localhost:4177
pnpm run docs:build     # docs/.vitepress/dist/
pnpm run docs:preview   # http://localhost:4178
```

页面编辑方式见[文档维护规范](./documentation-standards.md)。CI、Pages 和版本发布见[项目维护](./contributing.md)。
