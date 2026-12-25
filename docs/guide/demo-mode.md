# Demo 演示模式

Demo 在浏览器内通过 MSW 返回模拟接口数据。管理后台、会员前台和移动审批均可使用这一模式，适合演示界面与验证前端交互。实际的数据库读写、后台任务和外部服务集成需要使用完整开发环境。 [快速开始](./getting-started.md)

## 本地体验

安装工作区依赖后，从仓库根目录启动。

```bash
pnpm run dev:demo
```

脚本以 `vite --mode demo` 运行，读取 `packages/web/.env.demo` 中的 `VITE_DEMO_MODE=true`。默认地址如下，管理后台使用 `admin` / `123456` 登录。

| 入口 | 地址 |
| --- | --- |
| 管理后台 | `http://localhost:5373/` |
| 会员前台 | `http://localhost:5373/member.html` |
| 移动审批 | `http://localhost:5373/approval.html` |

如需和完整开发环境同时运行，给 Demo 使用不同的端口，避免两个站点共用 Service Worker scope。

```bash
pnpm --filter @zenith/web run dev:demo --port 5374
```

## 构建和预览

构建时指定 Demo 的部署标识。根脚本先构建 `@zenith/shared`，Web 完成类型检查后，逐个构建 `entries.json` 的入口并预压缩 `packages/web/dist/`。

::: code-group

```bash [Bash]
VITE_DEPLOYMENT_ID=demo-local pnpm run build:demo
pnpm --filter @zenith/web run preview
```

```powershell [PowerShell]
$env:VITE_DEPLOYMENT_ID = 'demo-local'
pnpm run build:demo
pnpm --filter @zenith/web run preview
```

:::

本地预览默认使用 `http://localhost:4173/`。发布到子路径时，在构建时设置带末尾斜杠的 `VITE_BASE_URL`。GitHub Pages 为官方 Demo 注入 `/zenith-admin/demo/` 与 `VITE_DEPLOYMENT_ID=github-pages-demo`，并将 Web 产物合入文档站。 [在线 Demo](https://zenith-foundry.github.io/zenith-admin/demo/)

## Mock 的入口和边界

三个 React 入口都在 `VITE_DEMO_MODE=true` 时按需调用 `enableMocking()`。MSW 从 `BASE_URL` 下的 `mockServiceWorker.js` 启动，因此静态托管需要保留这个文件，使用 HTTPS 或 localhost，并把后台路径回退到同一子路径下的 `index.html`。

- `packages/web/src/mocks/data/` 存放演示数据，能复用时取自 `packages/shared/src/seed/`。
- `packages/web/src/mocks/handlers/` 维护各域行为，由 `handlers/index.ts` 注册。接口路径与入参随 Shared 契约同步，用 `mock(op, resolver)` 绑定操作。
- 演示数据由浏览器端 Mock 管理，覆盖范围以已注册的 handlers 为准。上传、AI、支付、OAuth、WebRTC 等涉及外部服务的流程，演示效果由相应 Mock 或降级交互决定。

修改 Demo 功能时，校验相应的 Web 用例和三个入口中受影响的交互。契约调用链见[项目结构](./project-structure.md)，站点发布方式见[项目维护](./contributing.md)。
