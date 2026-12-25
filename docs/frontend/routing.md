# 前端路由与菜单

本页介绍 Zenith Admin 前端路由注册、动态菜单、路由守卫和标签页机制。Web 使用 **TanStack Router v1**（代码路由）：管理后台主入口使用单一路由树 `packages/web/src/router/app-routes.tsx`（公开路由 + `beforeLoad` 保护的受保护布局 + 后台壳层），并通过 `Register` 注册路由类型；移动审批与会员入口分别使用独立路由树 `approval/router.tsx`、`member/router.tsx`，均使用原生 Router API。共享扁平查询串解析、history 与位置 href 工具位于 `lib/router-core.ts`，离开确认基于原生 `useBlocker` 封装于 `lib/router-leave-guard.ts`，保活页面路由快照位于 `lib/page-route-context.tsx`。后台壳层、公共组件、实体关联导航与动态业务页面均直接基于原生 Router API；动态菜单页面的查询参数通过 `lib/page-search.ts` 的 `usePageSearch` + 字段 schema 进行 typed parse/序列化与规范化回写。

---

## 整体路由策略

Web 使用 TanStack Router v1。后台浏览器入口使用 `createBrowserHistory`（`basepath` 来自 `BASE_URL`）；Electron 后台、会员前台和移动审批使用 `createHashHistory`。三个 Web 入口定义在 `packages/web/entries.json`。 [项目结构](../guide/project-structure.md)

后台路由分两类：

- **静态代码路由**：登录、密码重置、回调页、公开页、`/`、`/profile`、`/announcements`、`/inbox`、`/search`、`/forbidden`、`/users` 重定向，以及 `ADMIN_CONTEXT_ROUTES` 中的固定业务深链（`/workflow/launch/:definitionId`、`/workflow/instance/:id`、`/report/dashboards/:id/design`、`/report/dashboards/:id/view`、`/report/print/:id/design`、`/report/fill/:code`、`/system/oauth2-apps/:id`）都通过 `createRoute` 注册为真实路由节点；固定壳层页由 `AdminLayout` 的 `<Outlet />` 渲染，业务深链的 `beforeLoad` 先通过 route context 的 `queryClient` 预热菜单树并校验菜单归属与权限码，失败抛 `notFound()` 进入路由级 `NotFoundOrForbidden` 边界，通过后再按需加载页面注册表组件；页面通过 `getRouteApi(...).useParams()` 读取类型安全参数
- **动态菜单页面**：登录后从 `GET /api/menus/user` 获取当前用户菜单树，`AdminPageHost` 在后台 catch-all 路由内按菜单 `path` + `component` 解析并渲染页面，同时承载外链内嵌菜单和登录后可见的开放平台隐藏入口；保活页面的 `<Activity>` 缓存常驻在 `AdminLayout`，切到固定路由时只隐藏而不卸载

菜单侧边栏与动态页面分发使用同一棵用户菜单树，因此可见菜单与可访问页面保持一致。

## 登录态分流与路由守卫

`App.tsx` 通过 `useAuth()` 读取认证状态，管理后台始终使用同一个 `appRouter` 实例，并把 `auth` / `queryClient` 注入路由 context；登录态变化时触发 `appRouter.invalidate()`，由路由 `beforeLoad` 重新裁决跳转。

| status | 渲染结果 |
| --- | --- |
| `checking` | `AppChrome` + `PageLoading`，用于本地有 token 且正在请求 `/api/auth/me` 的阶段 |
| `unavailable` | `AppChrome` + `FullPageRetry`，凭证保留，支持离线感知、重试与「重新登录」 |
| `anonymous` | 渲染 `appRouter`；受保护布局的 `beforeLoad` 发现未登录时抛 `redirect()` 到 `/login?redirect=...` |
| `authenticated` | 同一 `appRouter`；受保护布局 `beforeLoad` 放行后懒加载 `AdminApp`（维护门禁 + `PreferencesProvider`）→ `AdminRouteShell` 加载菜单 → `AdminLayout` |

`checking` 与 `unavailable` 在 Router 之前返回，但仍包裹 `ThemeProvider` 与 `ElectronTitleBar`，保证深色模式与 Electron 标题栏立即生效。

### 匿名可访问的路由

- `/login`
- `/reset-password`
- `/oauth/callback/:provider`
- `/enterprise/callback`
- `/oauth2/authorize`
- `/public/payment/link/:token`
- `/public/report/:token`
- `/public/ai-chat/:token`
- `/public/drive/:token`
- 其他路径命中受保护布局的 catch-all，`beforeLoad` 重定向到 `/login`，并以 `redirect` query 保留来源路径

### 已登录访问认证页

- `/login` 的 `beforeLoad` 默认跳转到合法 `redirect` 目标；目标必须以 `/` 开头、非 `//`、非 `/login`，否则回首页；路由对 `redirect` / `add_account` / `username` 做 search 校验
- `/login?add_account=1` 渲染登录页进入添加账号模式，保留当前登录态，成功后切换为新账号
- `/reset-password` 的 `beforeLoad` 跳转首页
- `/search` 通过 `validateSearch` 校验 `q` / `type` / `entityType` / `entityKey`，页面通过 `getRouteApi` 读写 typed search

移动审批入口的受保护布局通过路由 context 中的同步会话 getter 判断登录态，并以 `returnTo` search 参数跳转登录页；`approval/lib/session.ts` 统一暴露会话快照，`ApprovalRouterHost` 在登录/登出、token 清理与跨页签 storage 变更时失效 Router 重新执行守卫。路由树集中在 `approval/router.tsx`，`/` 列表页通过 `useListSearch` 按审批筛选 schema 校验并同步已提交条件。路径参数由路由包装组件传入页面。会员入口路由树集中在 `member/router.tsx`，会员会话同样通过路由 context 中的同步快照 getter 提供，受保护布局的 `beforeLoad` 根据会话 loading / member 状态统一跳转登录或放行；`MemberAuthProvider` 登录/登出/刷新状态变化时失效 Router 重新执行守卫，公开布局的登录/注册弹窗上下文、`MemberLink`、懒加载页面与未登录回跳均使用原生 Router 实现。

主路由配置了默认 `pendingComponent` / `errorComponent` / `notFoundComponent`（`router/route-fallbacks.tsx`），移动审批与会员入口同样配置自定义 pending / error 兜底（错误兜底复用 `RouteErrorFallback`），三个入口最外层均由 `PageErrorBoundary` 包裹；固定壳层路由使用 `lazyRouteComponent` 按需加载；后台菜单悬停/聚焦时由 `preloadPageComponent` 预热对应页面 chunk，已登录冷启动与登录成功由 `shell-prefetch` 并行预热壳层、查询与页面资源。会员与移动审批使用 Hash History 并启用 `scrollRestoration`；管理后台因为内容滚动容器是 `.admin-content`，滚动恢复由 `AdminPageHost` 自行维护。开发模式下访问地址追加 `?tanstack-devtools` 可按需加载 `@tanstack/react-router-devtools` 面板。

---

## 后台列表 URL

偏好设置「列表状态同步到地址栏」默认关闭。开启后，后台列表将已提交的筛选、分页和排序写入 URL，便于复制链接分享当前列表。关闭时，列表状态保存在当前页面实例，带列表参数的链接会应用这些参数并清理地址栏。每个列表声明自己的参数命名空间。页面内部的激活页签由 `useUrlTabState` 管理，业务作用域、分栏选中项与详情入口按各自的路由规范处理。查询、排序和分页见[列表页模式](./data-fetching.md#列表页模式)。后台和公开看板按动态筛选器定义使用 `filter.<id>` 字段。

后台标签切换时按[标签页与页面缓存](#标签页与页面缓存)恢复地址和页面状态。

## 动态菜单页面分发流程

```text
存在 token（含刷新页面）
    ↓
prefetchAdminShell()（lib/shell-prefetch.ts）与 /api/auth/me 并行启动：
  预热 lucide 图标表 · import() AdminLayout / DashboardPage · prefetch GET /api/menus/user 与 /api/settings/me
    ↓
AuthProvider 拉取 /api/auth/me 成功 → App.tsx 注入 auth context；受保护布局 beforeLoad 放行后懒加载 AdminApp（维护门禁 / PreferencesProvider）
    ↓
AdminRouteShell 调用 useCurrentUserMenuTree() → GET /api/menus/user   当前用户可见菜单树（hooks/queries/menus.ts，staleTime 5 分钟）
    ↓
首载 gate：仅此一个查询 isPending 时显示 PageLoading；后台 refetch 保留旧数据
    ↓
AdminLayout：静态壳层路由与固定业务深链走 <Outlet />；动态菜单页面走常驻的 AdminPageHost
    ↓
AdminPageHost 用 flattenMenus() / embed 菜单匹配 pathname 与路径参数，
用 lazyPageComponent(m.component)（utils/page-registry.ts）解析懒加载组件并按需渲染
```

后台固定路由（`/`、`/profile`、`/announcements`、`/inbox`、`/search`、`/forbidden`、`/users` 重定向）、固定业务深链与公开路由由 `appRouter` 的静态代码路由承载；动态菜单页面、外链内嵌与登录后隐藏入口由 `AdminPageHost` 统一分发，避免为服务端菜单在构建期生成路由文件。侧边栏继续使用同一用户菜单树。

启动时加载当前用户的菜单树。落入兜底路由时才请求当前租户的有效路由模式目录。

页面节点承载导航和读权限；操作权限只由权限注册表/权限目录承载，不生成菜单节点。`getUserMenuIds()` 只返回显式页面授权；只授予读/操作权限时页面不注册（API-only）。页面授权缺少读权限时由服务端 fail-closed，前端不自行从权限码推导页面。

catch-all 的 403 / 404 判别使用 `GET /api/menus/paths` 的轻量页面路径集合（任意登录用户可读），不依赖 `system:menu:list` 的管理菜单树；命中已知路径但不在当前用户菜单中时返回 403，否则 404。

### 动态菜单运行时优化

- `lib/route-match.ts` 编译并缓存菜单路径模式正则；`lib/route-index.ts` 按路径首段静态段分桶并保留原始优先级顺序，`AdminPageHost` 只匹配对应桶与通用兜底路由，避免每次导航扫描全部菜单路由。
- 侧边栏菜单项悬停/聚焦时通过 `preloadPageComponent` 预加载对应 `page-registry` 页面 chunk，降低首次进入动态页的下载等待。
- `AdminPageHost` 对当前页内容元素做 memo 化，稳定 `PageRouteProvider` 快照引用，避免壳层其他状态更新触发页面重复渲染；保活快照仍按路径保存并按页签回收。

### 动态页面 typed search

动态菜单页面的路径与组件仍由服务端菜单驱动，无法在静态路由树上逐页声明 `validateSearch`，因此页面使用 `usePageSearch` 在页面边界声明查询 schema：

```tsx
const detailSearch = {
  tab: enumField(['all', 'unread'] as const, 'all'),
  id: optionalNumberField({ integer: true, positive: true }),
  keyword: optionalStringField(),
};

const search = usePageSearch(detailSearch);
search.values.tab; // 'all' | 'unread'
search.set({ id: 42, keyword: 'hello' }, { replace: true });
```

- 字段构造器覆盖字符串、可选字符串、数字/可选正数、布尔、枚举，以及 `jsonField` / `stringArrayField` / `customField`，可表达数组、JSON 和看板筛选等动态 schema
- 解析失败或非法值回退到默认值或 `undefined`。`normalizePageSearch` 基于 Router 最新位置规范化查询串，按 `replace` 写回当前 schema 的字段。
- `set` 支持对象或函数式 patch；`undefined` / 空值按字段语义从 URL 删除，未声明参数原样保留
- `clear` 移除当前 schema 声明的参数并保留其他参数与 pathname/hash；`set` / `clear` / 规范化回写统一经 `hooks/useReplaceRouterSearch.ts` 原生 helper 处理，页面禁止直接操作 raw `URLSearchParams`
- schema 定义在模块级常量，避免每次渲染重复解析依赖；看板筛选等运行时字段使用 `useMemo` 生成的动态字段 schema

### 菜单数据的加载失败语义

- **用户菜单树失败**：渲染整页「导航菜单加载失败」重试页，并提供退出登录入口
- **路由目录失败**：兜底路由显示可重试的加载失败页

### 权限变更即时生效

授权变更用 `invalidateCurrentUserAccess(qc)` 统一失效当前用户菜单、会话权限和脱敏视角。菜单结构变化时传第二参数 `true`，同时刷新页面路径、授权选项和权限目录。跨会话更新由 `identity:permissions-changed`、WebSocket 重连与会话的 `permissionBoundaryAt` 触发校准。 [权限治理](../workflow/access-governance.md)

### 菜单 `component` 字段与页面注册表

菜单表中 `component` 字段存储**相对于 `packages/web/src/pages/` 的文件路径**，不含 `.tsx` 后缀，例如 `/system/users` 对应 `system/users/UsersPage`。

解析统一走 `src/utils/page-registry.ts`：

- 后台 `page-registry.ts` 收集 `../pages/**/*Page.tsx` 并合并业务表单映射，排除骨架和测试文件
- `resolvePageLoader(component)` 返回动态 import loader；`hasPageComponent(component)` 用于存在性判断
- `lazyPageComponent(component)` 返回缓存过的 `React.lazy` 组件；路径不存在返回 `null`，路由跳过注册并打印 warning
- `BusinessFormHost` 通过独立的 `business-form-registry.ts` 解析 `pages/biz/**`、`*BusinessForm.tsx`、`*ApprovalView.tsx`。移动审批只引用该表单注册表

::: warning 命名即注册
glob 命中的每个文件都是独立的动态入口：页面内部的子组件、Tab、弹窗、面板**不得**以 `*Page.tsx` 命名，否则会从所属页面 chunk 中被拆出、多一次请求，并在注册表里多带一份预载依赖表。反过来，能被菜单 `component` 或工作流 `customForm` 引用的组件必须符合上述命名，否则 `hasPageComponent` 返回 `false`。`src/utils/page-registry.test.ts` 校验所有种子菜单与种子自定义表单都能解析。
:::

### 外链内嵌菜单

`isExternal + embed` 的菜单注册为内部路由 `/embed/{菜单 id}`，由 `EmbedPage` 使用 iframe 嵌入 `m.path`。

---

## 路由守卫

### 无权限保护（403 / 404 判别）

访问未注册路由时，`AdminPageHost` 用 `lib/route-match.ts` 的 `matchRoutePath` 精确匹配有效路由模式（按路径分段匹配，支持 `:param` 参数段与 `*` splat，忽略尾斜杠），未命中时由 `NotFoundOrForbidden` 判断。普通路径与带参数的路径沿用路由模式。

- 路径对应菜单页面存在、但当前用户菜单未注册 → 403
- 路径不存在、页面停用或超出租户可用功能 → 404
- 固定路由与 `/` 不参与 403 判别

::: warning 页面级权限只能由动态菜单承载
不要在 `AdminPageHost` 或静态路由树中为菜单页面另写无守卫的硬编码分支。同一路径的固定分支会遮蔽菜单过滤，造成未授权访问。
:::

导航离开确认（工作流发起页、CMS 编辑、系统设置、Wiki 编辑）统一通过 `lib/router-leave-guard.ts` 的 `useRouterLeaveGuard` / TanStack Router 原生 `useBlocker` 实现；保活页签中的隐藏页签只在其路径为当前激活路径时才参与拦截。

隐藏详情页通过 Shared 的 `PAGE_ROUTE_RULES` 声明所属页面与所需能力。目录补齐用于展示导航层级。业务深链由 `ADMIN_CONTEXT_ROUTES` 声明并继续接受接口的实体级校验。

### 业务深链的访问条件

| 路由 | 访问条件 |
| --- | --- |
| `/report/fill/:code` | `report:fill:record:create` 或 `report:fill:record:update` |
| `/system/oauth2-apps/:id` | 应用管理页面授权与 `system:oauth2-apps:view` |

### 按钮级权限

按钮级权限通过 `PermissionContext` + `usePermission` 实现。权限码来自 `/api/auth/me` 响应。

```tsx
import { usePermission } from '@/hooks/usePermission';

const { hasPermission, hasAnyPermission } = usePermission();

{hasPermission('system:user:create') && (
  <CreateButton onClick={openCreate} />
)}
```

`hasPermission` / `hasAnyPermission` 引用稳定，可安全作为 `useMemo` / `useCallback` 依赖。

---

## 系统内置路由

以下为后台壳层路由和业务深链（需登录，除非在匿名路由表中列出）。

- `/`：首页入口 `HomeEntry`，登录落地时按默认首页偏好跳转，日常手动访问进入仪表盘
- `/profile`：个人中心
- `/announcements`：公告中心
- `/inbox`：站内信
- `/workflow/designer/:id`：工作流设计器
- `/workflow/launch/:definitionId`：工作流发起页
- `/workflow/instance/:id`：流程实例详情页
- `/report/dashboards/:id/design`：看板设计器
- `/report/dashboards/:id/view`：看板查看页
- `/report/print/:id/design`：打印模板设计器
- `/report/fill/:code`：填报入口（带权限判断）
- `/system/oauth2-apps/:id`：应用详情
- `/search`：后台统一搜索
- OAuth 回调、授权页与公开支付、报表、AI 对话、网盘分享入口在后台布局之外
- `/users`：重定向到 `/system/users`
- `/forbidden`：无权限提示页

`FIXED_ROUTES` 引用 Shared 的 `ADMIN_SHELL_ROUTES`，包含 `/`、`/profile`、`/announcements`、`/inbox` 和 `/search`。这些路径由后台壳层声明。

---

## 标签页与页面缓存

后台布局包含多标签页导航（`hooks/useTabsStore.ts`、`layouts/AdminLayout.tsx`、`layouts/admin/TabBarItem.tsx`）。启用多标签时，访问的后台页面会在标签栏打开。

- 右键上下文菜单支持固定/取消固定、刷新、关闭当前、关闭其他、关闭左侧、关闭右侧、关闭全部
- 排序规则为首页、固定标签、普通标签；支持拖拽排序，固定区与普通区不混排
- 达到偏好 `tabsMaxCount` 时按 `tabEvictPolicy`（`fifo` / `lru`）淘汰可关闭标签，并显示一次提示
- `openTabBehavior` 控制新标签追加到末尾或插入到当前标签后
- 后台标签按 `pathname` 标识。切回已打开的标签时，通过该标签最后记录的完整站内地址恢复查询串和锚点。显式访问链接时以链接中的地址为准。开启「保持标签页」时，标签信息持久化到 `zenith_tabs`，完整地址按账号和租户保存于浏览器会话。
- 菜单「页面缓存」`keepAlive` 与用户偏好 `enableTabs`、`enablePageCache` 同时生效时，`AdminPageHost` 用 `<Activity>` 保留动态菜单页面实例、列表状态、草稿和滚动位置。缓存按已打开标签回收，最多保留 10 页。页面重新挂载时，开启同步的列表从 URL 恢复，关闭同步的列表从默认状态开始，显式传入的列表参数仍会应用。
- 缓存页通过 `PageRouteProvider` 读取自己的位置快照，只有当前页面可以写入地址栏。切到固定壳层路由时，已保活的动态菜单页面进入隐藏状态。
- 路由切换动画（偏好 `routeAnimation`：无 / 淡入 / 上滑 / 左滑）基于 React 19.3 `<ViewTransition>`：`layouts/RouteViewTransition.tsx`
  把偏好映射为 enter / exit class（`layouts/admin-styles/layout-modes-route.css` 的 `::view-transition-*(.route-vt-*)`），包裹 `AdminPageHost` 的缓存/非缓存
  页面容器；TanStack Router 导航（`startTransition` 包裹 `<Activity>` 显隐与页签刷新）都会触发，缓存页签切换同样有过渡。
  生效值统一取 `useRouteAnimation()`（减弱动态效果时为 `none`）；浏览器不支持 View Transitions 时自动跳过动画
- 「左滑」带方向感：页签栏发起的导航（点击页签、关闭页签落到邻位、关闭其他 / 左侧 / 右侧 / 全部）统一经
  `layouts/admin/useTabInteractions.ts` 的 `navigateToTab` → `layouts/route-transition-types.ts#navigateWithDirection`，目标页签位于当前页签左侧时
  `addTransitionType('route-back')`，`RouteViewTransition` 按类型选择反向 class（`.route-vt-slide-right-*`）；
  侧边菜单等其他入口不带类型，走默认前进方向

---

## 路由加载性能

- 登录页与公开路由壳位于入口静态依赖，`AdminApp`、`AdminRouteShell`、`AdminLayout`、固定壳层页面与其他页面继续懒加载；TanStack Router 路由树不引入 `@tanstack/router-plugin` 生成文件，动态菜单页面继续使用现有 `page-registry.ts` 动态 import
- 存在 token 时 `prefetchAdminShell()` 与 `/api/auth/me` 并行启动。认证后 `AdminRouteShell` 等待菜单树查询，再由 `AdminPageHost` 按菜单分发页面
- 后台布局内由 `layouts/RouteSuspense.tsx` 挂载路由懒加载边界，默认回退为 `PageLoading inline`。回退与页面内容分别由 `RouteViewTransition` 渲染，路由动效启用时，代码就绪后原地交叉淡化。
  页面和业务页签的数据首载规则见 [Zenith Skill · 管理后台加载反馈](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/constraints-frontend.md#管理后台加载反馈)。
- 后台布局内置 `NProgress` 顶部路由切换进度条，可由偏好 `showProgressBar` 关闭
- 登录/搜索/重置密码/OAuth 与公开分享等固定路由使用 `validateSearch` + route API 的原生 typed search；`useUrlTabState` / `useUrlSelectionState` / `useListDeepLink` / `useListSearch` 等共享 hooks 与实体关联导航均直接使用原生 `useRouterState` / `useRouter` / `useNavigate`（查询串替换统一收口到 `useReplaceRouterSearch`）；动态菜单页面通过 `usePageSearch`（`lib/page-search.ts`）声明查询字段 schema，支持字符串、整数/正数校验、布尔、枚举、JSON 数组与动态字段，更新时仅改声明字段并保留其他查询参数，非法值基于最新位置自动规范化回写且多个 schema 互不覆盖；保活快照由 `PageRouteProvider` 维护
- 开发模式通过 `?tanstack-devtools` 启用 TanStack Router Devtools（管理后台、会员入口、移动审批三个入口均支持）；三个入口均配置 `defaultPendingComponent` / `defaultErrorComponent`，管理后台另有 `defaultNotFoundComponent`，应用根均以 `PageErrorBoundary` 兜底
- `PageErrorBoundary` / `RouteErrorBoundary` 识别动态模块加载失败，提示页面资源加载失败并通过整页刷新恢复
- chunk 分层、体积预算与度量脚本见 [打包与首屏性能](./bundle-performance.md)

---

## 路由回归测试

- `src/lib/router-adapters.test.tsx`：覆盖 `lib/router-core.ts` 原生 href/search/history state 工具、`PageRouteProvider` 保活快照下 `usePageLocation` / `usePageParams` 的取值，以及 `usePageSearch` 的 typed 解析、局部更新与未知参数保留
- `src/lib/page-search.test.ts`：覆盖字符串、数字、可选正数、布尔、枚举、JSON 数组/对象字段的解析、默认值回退、序列化与规范化回写规则
- `src/lib/list-url-state.test.ts`：覆盖列表筛选字段的校验、日期与清空值的编解码，以及页码和每页条数的取值范围
- `src/hooks/useUrlStateHooks.test.tsx`：覆盖 `useReplaceRouterSearch` 原生更新、`useUrlTabState` / `useUrlSelectionState` 初始恢复与 `useListDeepLink` 纯函数消费逻辑
- `src/approval/lib/route-guard.test.ts` 与 `src/approval/lib/session.test.ts`：覆盖审批未登录回跳地址编码与会话快照变化
- `src/lib/route-index.test.ts`：覆盖动态菜单路径首段索引、静态桶命中、通配/参数兜底与原优先级顺序保持
- `src/router/admin-context-guard.test.ts`：覆盖固定业务深链守卫的菜单归属、权限码、通配权限、缺失鉴权与未知路径 `notFound` 行为
- `src/components/RouterDevtools.test.ts` 与 `src/components/RouterDevtools.injection.test.tsx`：覆盖 `?tanstack-devtools` 仅在开发模式生效，以及启用时懒加载注入 Devtools 面板
- `pnpm --filter @zenith/web run smoke:router`：启动本地 dev server 后运行三入口 smoke 矩阵（管理后台登录/typed search/固定深链/Devtools、会员公开页/受保护回跳/Devtools、移动审批未登录回跳/登录/查询恢复/Devtools）
- `pnpm --filter @zenith/web run smoke:router:bundle`：可离线运行的构建产物 smoke 矩阵，托管 `dist` 并用 Playwright 拦截 `/api/**` 固定 fixture，不依赖后端和真实账号即可验证三入口核心路由与守卫

列表与标签改动要验证两种同步模式。开启时检查 URL、前进后退及标签恢复，关闭时检查列表操作与带参访问后的地址栏。另分别开启、关闭页面缓存，核对切回后恢复的状态和实际的列表请求。

---

## pages 目录结构

`packages/web/src/pages/` 按业务域组织后台页面。管理后台菜单记录位于 `packages/shared/src/seed/menus/`，可沿 `component` 找到对应页面。会员前台与移动审批的页面分别在 `src/member/pages/` 和 `src/approval/pages/`。

---

## 新增页面的完整流程

1. 在 `packages/web/src/pages/<module>/<Name>Page.tsx` 创建页面组件（必须以 `Page.tsx` 结尾才会进入页面注册表；页面私有的子组件不要用该后缀）
2. 在 `packages/shared/src/seed/menus/` 登记页面并配置 `page-permissions.ts`，`component` 填相对路径，例如 `system/users/UsersPage`
3. 根据应用配置核对 License、租户套餐、页面访问授权与接口操作权限
4. 核对有页面授权、仅 API 权限和无权限的访问结果，检查页面注册表与路由测试

完整 CRUD 开发流程见 [`.agents/skills/zenith/SKILL.md`](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/SKILL.md)。
