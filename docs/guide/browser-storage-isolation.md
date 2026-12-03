# 同域子路径部署与浏览器存储隔离

同一 Origin 下可以运行多套 Zenith Web，例如 `https://example.com/project-a/` 和 `https://example.com/project-b/`。子路径用于区分站点入口，浏览器存储按 Origin 共享，因此每套部署需要自己的存储命名空间。

## 配置路径与部署标识

Web 在构建时读取下列环境变量。每个部署标识必须匹配 `^[a-z][a-z0-9_-]*$`，同一部署的管理后台、会员前台和移动审批共用该值。日常发布继续使用同一标识，以便读取浏览器中已保存的数据。

| 环境变量 | 职责 | 项目 A | 项目 B |
| --- | --- | --- | --- |
| `VITE_BASE_URL` | 静态资源前缀、后台路由 basename 和 PWA scope | `/project-a/` | `/project-b/` |
| `VITE_DEPLOYMENT_ID` | 浏览器存储和 PWA 缓存命名空间 | `project-a` | `project-b` |

反向代理为每个前缀提供对应的静态产物和 SPA 回退，会员前台、移动审批可直接访问各自的 HTML 文件。默认 API 路径从同源 `/api` 开始。如果每个项目还代理到不同的 Server，在 Web 构建中分别指定 API 与 WebSocket 基地址。

```dotenv
VITE_BASE_URL=/project-a/
VITE_DEPLOYMENT_ID=project-a
VITE_API_BASE_URL=https://example.com/project-a
VITE_WS_BASE_URL=wss://example.com/project-a
```

上例要求代理把 `/project-a/api/...` 转发到项目 A 的 Server，并将上游路径恢复为 `/api/...`，同时保留 WebSocket Upgrade。

CMS 与会员前台共用 Origin 时，在 Server 的运行环境中设置同一个 `VITE_DEPLOYMENT_ID`，CMS islands 会用它查找会员会话。GitHub Release 的预构建 Web 使用 `release-artifact`，同域多套部署应按各自的标识从源码重新构建。 [前端部署](./deployment.md#前端部署)

## 存储如何隔离

Web 入口初始化时，由 `src/polyfills.ts` 安装 `src/utils/storage.ts` 中的存储封装。应用通过 `localStorage` 和 `sessionStorage` 读写的数据使用 `zenith:<deploymentId>:` 前缀。登录态、账号切换信号、偏好、草稿与上传断点随部署隔离。

Web 将部署标识传给 Analytics SDK，埋点存储使用 `zenith:<deploymentId>:analytics:<key>:<appId>`，其中 `appId` 用于标记入口。启用 PWA 时，Service Worker scope 使用站点路径，Workbox 使用 `zenith-<deploymentId>` 作为 `cacheId`。 [PWA 支持](./pwa.md)

新增直接使用 Cache Storage、IndexedDB 或广播频道的能力时，业务代码需要自行带上部署标识。`Storage` 封装限定了应用读写的键，浏览器权限仍以 Origin 为边界。

## 部署后检查

在同一浏览器分别访问两个站点并登录，核对刷新、退出登录、账号切换、偏好和草稿是否相互独立。完成一次分片上传和埋点采集，确认相关状态位于各自的命名空间。启用 PWA 时，还需在浏览器开发工具核对 Service Worker scope 和 Cache Storage，再分别访问各站入口。
