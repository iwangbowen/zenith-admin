# TanStack Router 引入评估

> 评估时间：2026-12
> 对象：`packages/web`（管理后台 / 会员前台 / 移动审批三个入口）
> 基线：当前 React Router DOM `7.18.8`（声明式 `<BrowserRouter>` / `<HashRouter>` + `<Routes>`）；TanStack Router Latest `1.171.0`（React peer `>=18 || >=19`，MIT）
> 本文是可行性评估，不包含代码改动。

## 1. 结论摘要

**可以引入，技术上兼容；但它是“中等收益 + 中等改造成本”，不是一次能显著改变现有架构的升级。**

建议分两种情况看：

- **会员前台 + 移动审批**：两个入口都是静态路由、HashRouter、页面数量少，**适合作为低成本试点**（各约 2–4 天）。
- **管理后台**：功能上可以迁，但 Zenith 的核心路由能力（服务端菜单驱动的动态页面、标签页保活、路由动效、URL 扁平查询参数约定）都长在 React Router 之上，TanStack Router 不能直接平替，需要自建适配层。**建议先 PoC 再决定，不建议直接全面替换。**

如果目标只是“换一个更现代的 router”，收益有限；如果你看重的是：
1. 内置可靠的导航拦截（替换当前对 `UNSAFE_NavigationContext` 的 monkey-patch）；
2. 新页面可用的类型安全路由参数 / 受控 Search Params（Zod 校验）；
3. `beforeLoad` / 路由上下文 / 预加载 / 错误边界等一等能力；
4. 与现有 TanStack Query / Hotkeys / Pacer / Virtual 技术栈一致；

那么值得先做会员/审批试点 + 管理后台 PoC，再决定是否迁移管理后台。

## 2. 现状盘点

### 2.1 现有路由形态

| 入口 | 文件 | Router | 说明 |
| --- | --- | --- | --- |
| 管理后台 | `packages/web/src/App.tsx`、`AdminApp.tsx` | 浏览器 `BrowserRouter`（`basename` = `BASE_URL`）；Electron 用 `HashRouter` | 登录态分流在 Router 之外；匿名路由 + 登录后动态路由；后台壳层 `AdminLayout` |
| 会员前台 | `member/App-member.tsx` | `HashRouter` | 顶层公共布局 + 受保护会员中心布局，静态路由约 25 条 |
| 移动审批 | `approval/App-approval.tsx` | `HashRouter` | 登录 + 受保护布局，静态路由 8 条 |

三个入口是独立 SPA / 独立 React root（`entries.json`），**可以按入口分批迁移、互不影响**。

### 2.2 管理后台的路由特性

- **固定路由**：登录、公开页、回调页、个人中心、工作流/报表/应用详情等带参数深链在 `App.tsx` / `AdminApp.tsx` 声明。
- **动态菜单路由**：登录后 `GET /api/menus/user` 拉取菜单树，`flattenMenus()` 得到 `path` + `component`，`utils/page-registry.ts` 通过 `import.meta.glob('../pages/**/*Page.tsx')` + `React.lazy` 动态解析组件，再在 `<Routes>` 中映射为 `<Route>`。
- **403 / 404 判别**：`isKnownMenuRoute()` 用 `matchPath` 对照 `GET /api/menus/paths` 判断“有页面但不可见”还是“不存在”。
- **标签页保活**：`KeepAliveOutlet` 用 React Router `useOutlet()` / `useLocation()`，配合 React 19 `<Activity>`、LRU 缓存、按 `keepAlive` 菜单白名单、页签关闭回收、滚动位置恢复、刷新版本号强制重建。
- **路由动效**：`RouteViewTransition` 基于 React 19 `<ViewTransition>`；`navigateWithDirection()` 用 `startTransition` + `addTransitionType` 包裹 react-router 的 `navigate`。
- **路由预取**：`lib/shell-prefetch.ts` 与 `/api/auth/me` 并行预热布局/页面 chunk、菜单/偏好查询；依赖 `matchPath` 与读取当前 path/hash。
- **导航拦截**：`useLaunchLeaveGuard`（工作流发起页、CMS 编辑器、设置编辑器、Wiki 编辑页等）因为声明式 Router 没有 data-router blocker，直接劫持 `UNSAFE_NavigationContext` 的 `navigator.push/replace/go`；`useListSearch` 用了 `UNSAFE_LocationContext`。
- **URL 查询参数**：列表筛选、分页、页签、选中/弹窗状态、审批筛选等大量依赖 `useSearchParams`，约定为扁平 `URLSearchParams` 字符串格式（`?page=1&keyword=...`），大量深链/书签/站内跳转依赖这一格式。

### 2.3 耦合规模

| 指标 | 数量 |
| --- | --- |
| 导入 `react-router-dom` 的源文件 | **203** |
| 使用 `useNavigate` / 调用 `navigate(...)` | 158 个文件 / **486 处** |
| `useLocation()` | 42 处 |
| `useSearchParams()` / `setSearchParams()` | 54 / 55 处 |
| `useParams()` | 32 处 |
| `useOutletContext()` | 6 处（会员端） |
| `UNSAFE_NavigationContext` / `UNSAFE_LocationContext` | 5 个文件 |
| `matchPath` | 2 个文件（`menu-routes.ts`、`shell-prefetch.ts`） |
| `Link` / `NavLink` | 6 / 2 个文件 |

API 形态以 `useNavigate()` + 字符串路径（`navigate('/system/users')`、`navigate(-1)`、对象形式 `{ search, hash }`）为主；`<Routes>` 仅出现在 3 个入口文件中，嵌套路由很少（会员端 `PublicLayout` 使用 `Outlet context`）。

## 3. TanStack Router 能力与匹配度

| 能力 | TanStack Router | 对 Zenith 的价值 / 匹配度 |
| --- | --- | --- |
| 运行时/版本兼容 | React `>=18 \|\| >=19`；Vite 支持；`createBrowserHistory` / `createHashHistory` / `createMemoryHistory`；`basepath` 配置 | **兼容**，浏览器/Electron/会员/审批的 hash/basename 需求都能满足；需验证项目使用的 TypeScript 7.1.2（TanStack 类型推断很重，官方仅说明推荐 TS 5.3+，未见 TS7 明确声明） |
| 路由树 | 代码路由（`createRoute` + `addChildren`）或文件路由（`@tanstack/router-plugin` 生成 `routeTree.gen.ts`）；`router.update({ routeTree })` 可运行时更新路由树 | **可用但不完全匹配**：Zenith 页面由 DB 菜单驱动，编译期不存在完整路由树；文件路由/生成类型的主卖点基本用不上 |
| 类型安全 params/search | 路径参数自动推断；`validateSearch`（Zod v4 可直接用，项目已有 Zod） | **新代码有价值**；但现有 486 处字符串式 `navigate` 与 109 处 `useSearchParams` 不会自动变成类型安全，需逐页改造 |
| Search Params 解析 | 默认 JSON-first（首层保持 URLSearchParams 兼容，数值/布尔自动转换，嵌套结构 JSON 编码）；可自定义 `parseSearch` / `stringifySearch`；`retainSearchParams` / `stripSearchParams` | **需谨慎**：现有 URL 约定为扁平字符串；必须配置兼容 parser/serializer 或保留原始字符串语义，避免改变链接/书签/测试期望 |
| 导航拦截 | 内置 `useBlocker` / `<Block>`，支持 `withResolver` 异步确认与 `enableBeforeUnload` | **明确收益**：可替换 4 个文件对 `UNSAFE_NavigationContext` 的劫持；注意保活页签的隐藏页面 blocker 不应拦截其他页签导航，需用当前 active path/路由匹配过滤 |
| `beforeLoad` / 路由上下文 | 支持异步 `beforeLoad`、抛 `redirect/notFound`、继承 `context` | **部分收益**：匿名/登录守卫、固定路由权限可移入；但动态菜单页面权限仍由服务端菜单 + `guard` 决定，且不能在菜单加载前静态注册 |
| Loader / SWR 缓存 | 内置轻量缓存 + loader | **不建议使用**：服务端状态已统一由 TanStack Query 管理；再引入 loader 缓存会与 Query 形成两套数据生命周期 |
| 预加载 / 预取 | `preload="intent"`、`router.preloadRoute` 等 | **部分收益**：现有 `shell-prefetch.ts` 已按菜单/权限手工预热；可逐步替代，但动态菜单场景需先拿到菜单树 |
| 错误/加载/NotFound 边界 | 路由级 `errorComponent` / `pendingComponent` / `notFoundComponent` | **可替换部分自建**（`PageErrorBoundary`、`NotFoundOrForbidden`、`RouteSuspense`），但 403/404 语义需继续依赖菜单路径目录 |
| 嵌套布局 / Outlet context | 嵌套路由、pathless layout、route context；没有 React Router 的 `<Outlet context>`，可用路由 context 或普通 React Context | **低风险**：会员端只有 `PublicLayout` 一处 `Outlet context`，可改造成普通 Context |
| 保活（Keep-Alive） | **无内置页面保活 / `useOutlet` 元素快照**；路由切换会卸载离场路由组件 | **主要难点**：需保留并重写 `KeepAliveOutlet`（见 4.3） |
| 过渡 / ViewTransition | 不绑定具体动画方案，状态更新可配合 React 19 `<ViewTransition>` / `startTransition` | **需验证**：现有 `navigateWithDirection` 包的是 react-router 的 `navigate`，需验证 TanStack 导航在 `startTransition` + `addTransitionType` 下仍触发正确过渡 |
| 文件路由 / Vite 插件 | `@tanstack/router-plugin`，支持 `autoCodeSplitting` | **不建议使用**：与 `page-registry` 的 `import.meta.glob` 动态注册、现有 chunk 预算/环检测冲突；用代码路由更贴合现状 |
| 包体积 | `@tanstack/react-router` 解包约 1.08 MB（含 `@tanstack/router-core`、`@tanstack/history`、`@tanstack/react-store`、`isbot`）；`@tanstack/router-plugin` 仅构建期使用 | **需实测**：会替换 `react-router-dom`，净增量预计可控，但必须过现有 `check:bundle` 预算和 chunk 环检查 |
| 生态/维护 | MIT；与已有 TanStack Query 5 / Hotkeys / Pacer / Virtual 同源；社区活跃 | 利好；但项目目前已在用 React Router v7 最新版，并非旧版升级需求 |

## 4. 关键设计问题

### 4.1 动态菜单路由 vs 静态路由树

TanStack Router 最强的“路由树 + 编译期类型推导”依赖构建期知道路由。Zenith 的后台页面是 **DB 菜单 + 权限** 在登录后决定的，而且权限变更可即时刷新菜单，存在几种方案：

| 方案 | 做法 | 优点 | 问题 |
| --- | --- | --- | --- |
| A（推荐）固定路由 + 后台 catch-all 分发 | 固定路由（登录/公开/壳层/深链）按代码路由注册；`AdminLayout` 下挂一个 catch-all 路由，按当前 pathname 从菜单树 + `page-registry` 解析组件并渲染，403/404 也在分发器内判断 | 无需运行时修改路由树；与现有菜单驱动和 `page-registry` 最贴合；保活页签可以在分发器内继续用 `<Activity>` 缓存；不依赖 router plugin | 动态页面失去路径级静态类型与独立 `beforeLoad`；404/403/深链匹配逻辑仍需自建（可复用现有 `isKnownMenuRoute`） |
| B 运行时更新路由树 | 菜单加载/刷新后构造 `createRoute` 并用 `router.update({ routeTree })` 重建 | 路由级匹配完整、URL 与路由对象一一对应 | 仅代码路由能动态构造；类型推断退化为 `AnyRoute`；菜单/权限变更时 routeTree 更新可能触发当前路由重载、保活缓存失效；实现/测试复杂度更高 |
| C 文件路由生成 | 用 `@tanstack/router-plugin` 为 `pages/**` 生成静态路由文件 | 类型安全最好 | 与 DB 菜单动态性冲突；需要同步生成/维护几百个路由；与现有 `page-registry` 的 glob 动态懒加载和 bundle 分块策略冲突，**不推荐** |

### 4.2 API 迁移面

TanStack Router 与 React Router 的概念接近但 API 不兼容：

- 没有 `useSearchParams()` / `setSearchParams()`；改为 `useSearch({ from })` / `navigate({ search })`，search 是对象而非 `URLSearchParams`。
- 没有 `useLocation()` 的 `{ pathname, search, hash, state }` 形态；用 `useRouterState({ select })` 或 `useLocation()`（返回结构不同）。
- `useNavigate()` 只接受 `{ to, params, search, hash, replace, state }`（支持字符串 `to` 但不会解析 `?a=1`）；现有 486 处 `navigate('/x?y=1')`、`navigate(-1)`、`navigate({ search, hash })` 都需要适配。
- `Link` / `NavLink` 的 `to`、`search`、相对路径与 active 匹配语义不同。
- `Navigate` 组件、`Outlet context`、`useNavigationType`、`useOutlet`、`matchPath` 都需替换或实现等价物。
- `UNSAFE_NavigationContext` 的 blocker 方案全部改为 `useBlocker`。

可选做法：

1. **先做兼容层（推荐用于过渡）**：在 `@/lib/router-compat` 实现 React Router 风格的 `useNavigate` / `useLocation` / `useSearchParams` / `Link` / `NavLink` / `Navigate` / `Outlet` / `useOutletContext` / `useParams`，内部委托 TanStack Router。把 203 个文件的 import 批量切换为兼容层，再逐页迁移到原生 API。能把一次性大改拆成可控步骤，但兼容层需要严格覆盖 `search` 序列化、相对路径、state、basename、hash history 等语义，且必须补测试，避免成为长期技术债。
2. **直接全量改写**：没有中间层，长期最干净，但 486 处 `navigate` + 109 处 search 参数 + 203 个文件，回归面很大；不适合一次性推进。

### 4.3 标签页保活与路由动效

这是管理后台迁移的第二大难点：

- 当前 `KeepAliveOutlet` 依赖 `useOutlet()` 拿到当前路由匹配渲染出的 element，并按 pathname 存入 `<Activity mode="hidden/visible">` 缓存。
- TanStack Router 没有 `useOutlet` 等价 API（路由匹配由 `<Outlet>`/`useMatch` 渲染，离场路由会被卸载）。
- 采用 4.1 的方案 A 时，可以让后台 catch-all 路由组件自己接管“当前菜单页面组件”的渲染：
  - 用当前 location + 菜单树找到 `component`，`lazyPageComponent()` 取组件，`<Activity>` 按 pathname 缓存；
  - 页面组件需要的 params 从路由匹配结果/路径解析提供；
  - 滚动位置、版本刷新、LRU、关闭页签回收逻辑基本可以沿用。
  - 但这等于替换掉 `KeepAliveOutlet` 的 `useOutlet()` 输入源，需在 PoC 中确认缓存页面内 hooks（`useParams`、`useLocation`、`useSearch`、嵌套 Suspense）在 `<Activity>` 隐藏时行为正确。
- `RouteViewTransition` / `navigateWithDirection` 依赖 `startTransition` + `addTransitionType` 触发 React `<ViewTransition>`；TanStack 导航内部实现与 react-router 不同，需要验证保活页签切换和普通页面切换仍能触发正确 enter/exit。若 TanStack 导航不处于 transition 中，需要把 `router.navigate` 显式包进 `startTransition` 或调整封装。
- **导航拦截与保活交互**：当前 `useLaunchLeaveGuard` 通过 `activePathname` 确保只有当前可见页签的 guard 才拦截导航；TanStack `useBlocker` 是全局注册的，隐藏的缓存页面如果仍有活跃 blocker，可能误拦其他页签导航。迁移时必须在 `shouldBlockFn` 中用当前 location/可见状态过滤，或引入统一的“活动页面 blocker 注册表”。

**可行实现（推荐：catch-all 分发器 + 页面缓存宿主）**

TanStack 没有 `useOutlet()` 快照，但可以用“一个动态页面分发路由 + 自己渲染页面组件缓存”复刻现有保活语义：

```tsx
// 仅示意：AdminLayout 下的动态菜单 catch-all 路由
const dynamicMenuRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '$', // 匹配 /system/users、/report/fill/xxx 等所有菜单/深链路径
  component: DynamicMenuPageHost,
});

function DynamicMenuPageHost() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // 从菜单树 / ADMIN_CONTEXT_ROUTES / embed 菜单解析出：
  // - component：page-registry 的 React.lazy 组件
  // - keepAlive 是否命中 keepAlivePaths
  // - 路径参数（从 path pattern 解析，供缓存页的 useParams 使用）
  const page = useResolvedMenuPage(pathname);

  // 不可缓存页面：直接渲染当前 page（RouteViewTransition + Suspense + 现有边界）
  // 可缓存页面：用和现有 KeepAliveOutlet 相同的 Map + React 19 <Activity>：
  //   cache: Map<pathname, { element, version, scrollTop, params }>
  //   - 首次进入 pathname：创建 <PageRouteContext value={{ pathname, params, search }}>
  //       <RouteSuspense><Component /></RouteSuspense>
  //     </PageRouteContext> 并存入 Map
  //   - 渲染所有缓存项：<Activity key={`${path}:${version}`} mode={path === pathname ? 'visible' : 'hidden'}>
  //   - 页签关闭 / 超出 LRU / 刷新版本号 -> 删除或重建对应缓存项
  //   - 滚动位置记录与恢复逻辑直接沿用现有 KeepAliveOutlet
}
```

关键点：

- 页面组件依然来自现有 `page-registry.ts` 的 `lazyPageComponent`，不用为每个菜单生成 TanStack Route；固定路由（`/profile`、`/inbox`、`ADMIN_CONTEXT_ROUTES` 等）仍用独立代码路由。
- 缓存页内的兼容 hooks 需要按“所属页签”取值：
  - `useParams` 读取最近一层 `PageRouteContext.params`（隐藏页不会读到当前激活页的 params）；
  - `useLocation` / `useSearchParams` 在当前 `pathname === 缓存 pathname` 时跟随全局 router 的实时 location/search（保证同页改筛选参数仍响应），隐藏时返回该页签自己的快照，避免隐藏页被其他页签的 location 影响。
- 页面组件在 `Map` 中只创建一次 element 并复用，React 通过 `<Activity>` 的 key 保持组件 state；`RouteViewTransition` 包在缓存项内，继续走 React 19 `<ViewTransition>`。
- 隐藏页的 `useBlocker` 用当前可见 path 过滤（或复用现有集中式 `registerLaunchLeaveGuard` 的活动页判断），避免缓存页 blocker 误拦其他页签。
- `<Activity>` 隐藏时会暂停 Effects，恢复时重新执行，和现有 `KeepAliveOutlet` 行为一致；需要补充测试覆盖隐藏页的查询/定时器恢复、关闭页签释放缓存、刷新页签重建实例。

结论：**保活本身不是迁移阻塞项**，可用“catch-all 分发器 + 缓存宿主”实现；主要工作量在把 `KeepAliveOutlet` 的输入从 `useOutlet()` 换成页面注册表解析结果，以及验证 `<Activity>` + `RouteViewTransition` + 隐藏页 hooks 的行为。

### 4.4 查询参数兼容

TanStack 默认 `parseSearch` 是 JSON-first：`?page=1&flag=true` 顶层会变成 `{ page: 1, flag: true }`（数值/布尔），嵌套对象/数组会 JSON 序列化；而现有代码大量直接使用 `URLSearchParams.get()` 并期望字符串，URL 也被测试、书签、站内深链、可能的外部系统依赖。

建议：

- 若引入，**一期必须配置与现有 URL 完全兼容的 `parseSearch` / `stringifySearch`**（保留扁平字符串语义，或至少让兼容层继续只依赖原始 search string）；
- 新页面再逐步使用 `validateSearch` + Zod 获得类型化查询；
- 在 PoC 中加回归：登录后深链、列表筛选、分页、弹窗选中态、审批筛选、Electron hash 路由、`useListDeepLink` 的查询清理行为。

### 4.5 三个入口与现有测试/构建

- 会员端、审批端是独立 SPA，可以先迁；**管理后台可以不与它们同步迁移**，两套 router 在不同入口共存不冲突。
- 管理后台相关需要同步修改：
  - `App.tsx` / `AdminApp.tsx` 的 Router 装配与条件路由；
  - `lib/menu-routes.ts`、`lib/shell-prefetch.ts` 的 `matchPath` 和 hash/basename 读取；
  - `utils/page-registry.ts` 的组件解析（不必改，但路由注册改为分发器）；
  - `layouts/KeepAliveOutlet.tsx`、`AdminLayout.tsx`、`RouteViewTransition.tsx`、`navigateWithDirection`；
  - 4 处导航拦截 + `useListSearch` 的 `UNSAFE_LocationContext`；
  - `App.routes.test.tsx`、`shell-prefetch.test.ts`、`useTabsStore` 等相关测试；`docs/frontend/routing.md`；
  - Vite 入口 `main.tsx` / 会员 `main` / 审批 `main` 及 Electron Hash 模式；
  - 若使用 `@tanstack/router-plugin`，需要排在 `@vitejs/plugin-react` 之前，并处理生成文件被 lint/检查；**本评估建议不用该插件**。
- 包体积与构建：`check:bundle`、`check:chunk-cycles`、`bundle-baseline`、首屏 chunk 划分都可能受影响；TanStack Router 需从 `app-shared` 逻辑中正确分块，避免破坏现有手工 vendor 分组和循环依赖检查。

## 5. 建议的引入路径

### 阶段 0：PoC（2–4 天，可并行于试点）

- 在会员端或审批端独立入口引入 `@tanstack/react-router`（代码路由 + `createHashHistory`），验证：
  1. 静态路由、嵌套布局、`RequireMember`/`RequireAuth` 守卫、`Navigate` 重定向、`useParams`、`Link`/`NavLink`；
  2. Hash 路由与 `BASE_URL`（Electron/非根部署）；
  3. 与 React 19 / TypeScript 7.1.2 / Vite 8 构建、`npm run lint`、tsrs 类型检查、bundle 预算兼容；
  4. 若考虑管理后台：额外做一个“固定路由 + catch-all 动态菜单 + `<Activity>` 保活 + `ViewTransition` + `useBlocker`”的最小 demo，确认可复刻现有行为。

### 阶段 1：会员端 / 审批端试点（各 2–4 天）

- 替换 `HashRouter`/`<Routes>`/`<Route>` 为 `createRouter` + `createHashHistory` + 代码路由树；
- 用 React Context 或路由 context 替换 `Outlet context`；
- 跑回归测试和 Smoke；保留 `react-router-dom` 供管理后台使用，互不影响。
- 决定是否继续管理后台。

### 阶段 2（可选）：管理后台迁移

- 引入 `router-compat` 过渡层，批量替换 import；
- 固定路由迁为 TanStack 代码路由；动态菜单用 catch-all 分发器 + 现有 `page-registry`；
- 重写 `KeepAliveOutlet`（基于菜单解析组件 + `<Activity>`）和路由动效封装；
- 把 4 处 `UNSAFE_NavigationContext` 劫持迁移到 `useBlocker`，并验证保活隐藏页不误拦截；
- 逐页把 `useNavigate`/search 替换为原生 TanStack API，最后移除兼容层和 `react-router-dom`；
- 更新 `docs/frontend/routing.md`、测试与 bundle 基线。

工作量估算（1 名熟悉前端的工程师，含测试）：

| 范围 | 估算 |
| --- | --- |
| PoC | 2–4 天 |
| 会员端 + 审批端试点 | 0.5–1 周 |
| 管理后台（复用兼容层） | 2–3 周 |
| 管理后台（不用兼容层，逐处改写） | 3–5 周 |
| 文档/清理/bundle 回归 | 2–4 天 |

## 6. 风险与停止条件

### 主要风险

1. **动态路由与静态类型收益不匹配**：最强的 file-based/typed-route 能力被服务端菜单模型削弱；若为了迁就动态路由改成 catch-all，类型安全收益主要在固定路由和新页面。
2. **保活机制需要重写**：`KeepAliveOutlet` 依赖 `useOutlet()` 快照，TanStack 没有等价物；不能复用就要重构标签页缓存逻辑，回归风险集中在页签状态、滚动位置、隐藏页 effect 和导航拦截。
3. **Search Params 默认序列化会改变 URL 语义**：不做兼容配置会破坏深链/测试/Mock；做了兼容配置则暂时享受不到 JSON-first 优势。
4. **大面积 API 迁移**：203 个文件 / 486 处 `navigate`；兼容层可缓解，但会引入新的维护层；直接改则周期长、回归多。
5. **TypeScript 7.1.2 与 TanStack 重型类型推断的兼容性未验证**：需在 PoC 先跑通 `tsrs` 类型检查和 lint。
6. **Bundle/Chunk 体系**：项目有严格预算、chunk 环检测、手工预取；新 router 替换后需重新校准并检查首屏与按页 chunk。
7. **导航拦截与 `<Activity>` 保活的交互**：必须确保隐藏缓存页上的 dirty 表单不会阻止用户在另一个页签操作。
8. **React 19 ViewTransition 与 TanStack 导航的 transition 语义**：需实测，否则可能丢失路由动画。

### 停止/回退条件

- PoC 在会员/审批端出现 TS7 类型检查阻塞、或生产构建/bundle 预算无法通过且无合理配置空间 → 暂缓；
- 管理后台 demo 无法同时保住“动态菜单路由 + 标签页 Activity 保活 + ViewTransition 动画 + useBlocker 语义” → 管理后台不迁，仅保留会员/审批端或整体放弃；
- 兼容层需要大面积模拟 React Router 内部语义、逐渐变成第二个路由框架 → 停止管理后台迁移，避免“双路由”长期化。

## 7. 替代建议

如果目标只是解决当前几个痛点，不必为引入 TanStack Router 做全量替换：

- **导航拦截**：仅将 4 个 `UNSAFE_NavigationContext` 文件收敛到一个统一的、可测试的导航守卫模块（当前已在 `registerLaunchLeaveGuard` 中集中，继续加固/补测试即可）；
- **类型化查询参数**：在现有 `useSearchParams` 上增加 Zod 校验 helper（或引入 `nuqs` 等更轻量的查询状态库，但需评估是否值得多一个依赖）；
- **路由类型安全**：固定路由的 params 已有共享 `PAGE_ROUTE_RULES` / `ADMIN_CONTEXT_ROUTES` 约定，可通过集中常量与类型测试增强，不一定需要更换 router；
- **预加载/数据缓存**：继续使用 TanStack Query 与 `shell-prefetch`，TanStack Router 的 loader 缓存与 Query 重叠，不建议同时引入两套。

## 8. 参考

- TanStack Router Overview：<https://tanstack.com/router/latest/docs/overview>
- Quick Start：<https://tanstack.com/router/latest/docs/framework/react/quick-start>
- Code-Based Routing：<https://tanstack.com/router/latest/docs/framework/react/routing/code-based-routing>
- File-Based Routing：<https://tanstack.com/router/latest/docs/framework/react/routing/file-based-routing>
- Search Params：<https://tanstack.com/router/latest/docs/framework/react/guide/search-params>
- Navigation Blocking：<https://tanstack.com/router/latest/docs/framework/react/guide/navigation-blocking>
- History Types：<https://tanstack.com/router/latest/docs/framework/react/guide/history-types>
- 项目现状：[docs/frontend/routing.md](./routing.md)
