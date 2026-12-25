# 项目维护

本页说明仓库的工具链、合并检查、文档站发布与 GitHub Release。日常启动和本地校验命令见[本地开发](./development.md)。

## 依赖维护

根 `package.json` 声明 Node.js 版本范围并通过 `packageManager` 固定 pnpm 12.30.1，`pnpm-workspace.yaml` 定义工作区、依赖覆盖 `overrides`、构建许可 `allowBuilds` 与依赖技能隔离策略，`pnpm-lock.yaml` 锁定依赖。GitHub Actions 使用 Node 26 与同一 pnpm 版本，通过 `pnpm install --frozen-lockfile` 安装；容器构建使用同一 pnpm 版本和 lockfile。

`pnpm-workspace.yaml` 的 `allowBuilds` 管理依赖安装脚本，覆盖整个工作区。更新依赖时运行 `pnpm ignored-builds` 核对被拒绝或待批准的构建，再根据依赖所需的安装步骤维护许可；`pnpm approve-builds` 可用于交互审批。pnpm 12 默认对发布不足 24 小时的版本执行安装冷却，确需立即采用新发布版本时在 `minimumReleaseAgeExclude` 中登记精确版本。

TypeScript 编译与类型检查由精确固定版本的 `tsrs@7.1.0` 提供，对应 TypeScript 7.1.2。`typescript@^7.1.2` 继续保留在工作区依赖中，供 `packages/electron` 的 `dev` 脚本以 `tsc --watch` 监听主进程，并作为编辑器和工具链回退；升级 `tsrs` 时同步核对它移植的 TypeScript 版本与各工作区 `typescript` 版本。

## CI

`.github/workflows/ci.yml` 在 `master` push、PR、手动触发和每日 UTC 19:00 运行。

- CI 并行执行 `Lint`、`Test Shared`、`Test Web` 和 `Build / Bundle checks`；构建任务使用 `VITE_DEPLOYMENT_ID=ci-build` 并检查 Web 产物预算，汇总任务 `Lint / Test / Build` 要求全部通过。
- Server 独立生成测试计划。PR 根据基准提交选择受影响用例，其余触发方式使用全量计划。分片执行计划指定的文件，汇总门禁检查计划和所需分片。 [后端测试](../backend/testing.md#ci)

## 文档站与 Demo

`.github/workflows/pages.yml` 在文档、Web、Shared、根依赖文件或工作流配置发生相关变更时触发，也支持手动运行。工作流分别构建文档和 Demo，将 `packages/web/dist/` 复制到 `docs/.vitepress/dist/demo/`。PR 构建用于校验，发布步骤在非 PR 的运行中执行。

| 产物 | 构建方式 | 官方入口 |
| --- | --- | --- |
| 文档站 | `pnpm run docs:build`，VitePress 根据 `GITHUB_ACTIONS` 和 `GITHUB_REPOSITORY` 计算 Pages 基路径 | [文档站](https://zenith-foundry.github.io/zenith-admin/) |
| Demo | `pnpm run build:demo`，工作流注入仓库名对应的 Demo 子路径与 `VITE_DEPLOYMENT_ID=github-pages-demo` | [Demo 站](https://zenith-foundry.github.io/zenith-admin/demo/) |

仓库的 Pages 发布来源设为 GitHub Actions。本地文档构建默认使用 `/`，部署到官方仓库的 Pages 时使用 `/zenith-admin/`。页面和侧边栏的维护方式见[文档维护规范](./documentation-standards.md)，Demo 的本地步骤见[Demo 演示模式](./demo-mode.md)。

## 版本发布

1. 同步根目录与五个工作区的 `package.json` 版本，运行 `pnpm install --lockfile-only`。
2. 在 `docs/changelog/index.md` 添加对应的 `## vX.Y.Z - YYYY-MM-DD` 段落，作为 Release Notes。
3. 按变更范围运行 lint、测试和构建。Web 生产或 Demo 构建需要部署标识，文档与发布说明用 `pnpm run docs:build` 校验。
4. 提交到 `master` 并确认 CI 通过，在目标提交创建并推送 `vX.Y.Z` tag。

完整发布步骤与校验命令维护在仓库的 `.agents/skills/zenith/references/release.md`。

`.github/workflows/release.yml` 由版本 tag 或手动运行触发。手动运行时选择要打包的 ref，并填写对应的 tag。工作流使用 `VITE_DEPLOYMENT_ID=release-artifact` 构建，按 tag 提取 Release Notes 并上传两个归档。

| 归档 | 内容 |
| --- | --- |
| `zenith-admin-server-vX.Y.Z.zip` | `server/` 下的 `dist/`、`drizzle/`、`assets/fonts/`（默认字体子集）、`package.json` 与 `pnpm-workspace.yaml` 安装策略 |
| `zenith-admin-web-vX.Y.Z.zip` | `web/dist/` 静态产物和 `web/precompress.mjs`。预压缩副本可在部署时生成 |

包含 `-alpha`、`-beta` 或 `-rc` 的 tag 标记为预发布。Electron 安装包和热更新在应用版本服务中单独交付。 [部署说明](./deployment.md) [Electron 桌面客户端](./electron.md)
