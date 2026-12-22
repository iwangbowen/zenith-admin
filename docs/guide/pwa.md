# PWA 支持

Web 生产构建可通过 `vite-plugin-pwa` 生成 Manifest 和 Service Worker，默认关闭。安装入口和 SPA 导航回退以管理后台为目标，业务数据请求需要网络。

## 构建可安装站点

在 `packages/web/.env.production.local` 中添加前端配置。根路径部署使用 `VITE_BASE_URL=/`，子路径部署使用实际路径，例如 `/project-a/`。

```dotenv
VITE_PWA_ENABLED=true
VITE_DEPLOYMENT_ID=project-a
VITE_BASE_URL=/project-a/
VITE_APP_TITLE=Zenith Admin
VITE_APP_SHORT_NAME=Zenith
VITE_APP_DESCRIPTION=企业级后台管理系统
VITE_APP_THEME_COLOR="#3370ff"
```

Workbox 的导航回退页是 `index.html`，仓库的预缓存模式匹配 JS、CSS、字体和图片。启用 PWA 时，在部署用的 `packages/web/vite.config.ts` 中把回退页加入 `workbox.globPatterns`，让 Service Worker 能从预缓存解析该页面。

```ts
globPatterns: ['index.html', '**/*.{js,css,woff2,png,svg,ico}'],
```

```bash
pnpm --filter @zenith/web run build
```

部署 `packages/web/dist/`，确认 `manifest.webmanifest` 和 `sw.js` 能从该站点路径加载。Service Worker 需要 HTTPS 或 localhost。Docker 构建时把这些公开配置传入镜像构建阶段。 [Docker 部署](./docker.md#配置-web-镜像构建)

## Manifest 和缓存

| 项目 | 当前配置 |
| --- | --- |
| 启动地址与 scope | 都取 `VITE_BASE_URL`，默认 `/` |
| 安装样式 | `standalone`，默认主题色为 `#3370ff` |
| 更新策略 | `autoUpdate` |
| 静态预缓存 | JS、CSS、WOFF2、PNG、SVG、ICO 等静态资源。Workbox 单文件上限为 4 MiB，部分大型文档渲染 chunk 由网络按需加载 |
| 导航回退 | `index.html`，排除部署路径下的 API |
| API | 业务数据从网络获取，预缓存限于构建资源 |
| Workbox `cacheId` | `zenith-<VITE_DEPLOYMENT_ID>` |
| Vite 开发服务 | `devOptions.enabled=false` |

图标来自 `packages/web/public/icons/icon-192.png` 和 `icon-512.png`。替换品牌图标时保留两种尺寸，Manifest 使用普通安装图标。

## 部署后检查

1. 在目标 Origin 的浏览器开发工具中查看 Manifest 的 `start_url`、Service Worker scope 和 Cache Storage。多个同源项目要使用各自的部署标识和路径。 [子路径部署与存储隔离](./browser-storage-isolation.md)
2. 检查安装后的管理后台和真实 API 请求。同一个 scope 如需访问 `member.html`、`approval.html` 或其他独立页面，将相应路径加入 `navigateFallbackDenylist`，由静态站点提供这些页面。
3. 给入口 HTML、Manifest 和 Service Worker 脚本设置可重新验证的缓存响应。使用仓库 Nginx 模板时，请给 `sw.js` 设置单独的缓存策略，避免落入静态 JS 的长期缓存规则。

Demo 入口由 MSW 管理演示用 Service Worker，独立于用于安装 Web 站点的 PWA 配置。Electron 安装包使用桌面客户端的更新机制。 [Demo 演示模式](./demo-mode.md) [Electron 桌面客户端](./electron.md)
