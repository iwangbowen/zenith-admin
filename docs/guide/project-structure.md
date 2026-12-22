# 项目结构

Zenith Admin 是一个 pnpm workspace monorepo。Server 提供业务 API、后台运行时与 CMS 前台，Web 提供管理后台、会员前台和移动审批，Shared 维护跨运行时契约。

```text
zenith-admin/
├── packages/
│   ├── shared/          # 领域契约、校验、常量与种子数据
│   ├── server/          # API、Worker、Subscriber 与 CMS
│   ├── web/             # 三个 React 入口与浏览器 Demo
│   ├── analytics-sdk/   # 浏览器埋点、性能与错误采集
│   └── electron/        # 桌面窗口、preload 与在线升级
├── docs/                # VitePress 文档站
├── docker/              # 反向代理、容器入口与 Studio 构建
├── .github/workflows/   # CI、Pages 与 Release
├── .agents/skills/      # Zenith 开发流程和约束
├── AGENTS.md            # 系统边界、运行时与规范入口
├── Dockerfile
├── docker-compose*.yml  # 生产、开发及 Compose 覆盖配置
└── package.json         # 工作区、工具链与根脚本
```

## `packages/server`

Server 以 Hono 和 Drizzle 组成模块化单体，通过 `ZENITH_ROLES` 分配 HTTP / WebSocket 接入和后台任务执行。API 与 Worker 访问同一套 PostgreSQL 和 Redis，跨进程实时消息由 Redis pub/sub 扇出。

| 路径 | 职责 |
| --- | --- |
| `src/index.ts`、`src/bootstrap/` | 校验配置、启动 API 与 Worker、注册任务和订阅、管理停机 |
| `src/app.ts`、`src/app-core.ts` | `createApp()` 装配中间件、业务路由、OpenAPI、Mastra API 与 CMS 兜底 |
| `src/routes/{domain}/`、`src/middleware/` | HTTP 协议、参数校验、认证与权限等请求边界 |
| `src/services/{domain}/`、`src/integrations/` | 业务规则、事务与外部系统适配 |
| `src/db/schema/`、`src/db/seed.ts`、`drizzle/` | 持久化模型、种子入口和迁移 SQL |
| `src/cms/` | 站点渲染、主题、静态化与浏览器 islands |
| `src/lib/` | 契约路由适配、任务中心、缓存、文件存储、通知与基础设施 |
| `src/domain-manifest.json`、`src/test-utils/` | 测试领域归属、跨域组、应用装配与契约验证 |
| `scripts/` | 开发编排（migrate / seed 指纹检查 / esbuild 预打包 watch）、部署目录打包、CMS 渲染资产与 PDF 字体构建 |

路由注册从 `src/routes/index.ts` 和 `src/routes/domain-loaders.ts` 查起；路由内的异步服务函数通过 `src/lib/lazy-service.ts` 按需加载。开发进程由 `scripts/dev.mjs` 打包到 `.dev/` 后由 node 执行。测试装配和分片见[后端测试](../backend/testing.md)。

## `packages/web`

React 19、Vite 8 和 Semi Design v2 构成 Web 工作区。`entries.json` 定义入口，`scripts/build.mjs` 逐入口构建到同一个 `dist/`，随后生成预压缩副本。

| HTML 入口 | 源码入口 | JS 产物目录 |
| --- | --- | --- |
| `index.html` | `src/main.tsx`，承载管理后台、公开和嵌入页 | `dist/assets/` |
| `member.html` | `src/member/main-member.tsx`，会员前台 | `dist/assets-member/` |
| `approval.html` | `src/approval/main-approval.tsx`，移动审批 | `dist/assets-approval/` |

- 后台菜单页面位于 `src/pages/`，由 `src/utils/page-registry.ts` 注册；动态菜单页面由 `layouts/admin/AdminPageHost.tsx` 按服务端菜单与 `lib/route-index.ts` 索引分发，并通过 `lib/page-search.ts` 的 `usePageSearch` 管理 typed search 与规范化回写。移动审批等入口用 `src/utils/business-form-registry.ts` 加载工作流业务表单。
- 路由树位于 `src/router/app-routes.tsx`（管理后台）、`src/approval/router.tsx` 和 `src/member/router.tsx`，统一使用 TanStack Router 代码路由；`src/router/admin-context-guard.ts`、`src/lib/page-route-context.tsx` 与 `src/lib/router-leave-guard.ts` 分别承载业务深链守卫、保活快照与离开确认。
- `src/layouts/`、`src/components/` 和 `src/styles/` 分别维护后台布局、公共组件和全局样式。
- `src/hooks/queries/` 维护域查询和变更 hooks，`src/lib/contract-query.ts` 按 Shared 契约派生调用。
- `src/mocks/` 包含 Demo 的数据和 MSW handlers，`bundle-budget.json` 定义分包预算。见[打包与首屏性能](../frontend/bundle-performance.md)。

## `packages/shared`

`src/{domain}/contracts/` 保存实体 schema 以及操作的方法、路径、入参与响应。业务域同时维护相应的校验、常量和类型。Server 路由与 OpenAPI、Web 调用和 Demo handlers 使用同一套契约。

模块以 `@zenith/shared/{domain}` 子路径导入，公开入口以 `packages/shared/package.json` 的 `exports` 为准。`src/seed/` 提供菜单、权限配置和初始数据。运行时设置由 `src/settings/modules/` 和注册表维护。见[运行时设置](../backend/settings.md)。

## `packages/analytics-sdk`

`src/` 提供页面访问、交互事件、Web Vitals、前端错误和会话回放采集，也有 CMS 使用的浏览器采集入口。SDK 通过分析接口上报，可在 Web 之外接入。见[数据分析](../analytics/index.md)。

## `packages/electron`

`src/main.ts` 管理窗口与导航，`src/preload.ts` 暴露受限 IPC，`src/updater.ts` 对接应用版本服务。`electron-builder.config.js` 定义平台目标与 Web 资源打包方式。见[Electron 桌面客户端](./electron.md)。

## `docs`

`guide/` 存放入门和部署指南，`backend/`、`frontend/` 存放技术专题，`product/` 和业务域目录描述产品能力。`.vitepress/config.mts` 维护导航，`.vitepress/theme/` 维护主题与首页组件，`changelog/` 存放发布记录。见[文档维护规范](./documentation-standards.md)。

## 分层原则

常规业务调用从 Web 页面经域 hooks、契约调用层与请求适配器进入 API。Server 通过中间件与路由接收请求，再进入 Service 和数据库或外部适配器。Shared 位于依赖图底部，Server、Web 和 SDK 复用它的契约与类型。Demo 在浏览器 API 边界提供模拟响应，Electron 使用同一 Web 构建链路打包桌面界面。
