# 打包与首屏性能

Web 从 `packages/web/entries.json` 定义的管理后台、会员前台和移动审批入口分别构建。调整入口、静态依赖或 chunk 规则时，用生产产物核对首屏与总量预算。硬约束维护在 Zenith Skill。 [前端打包约束](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/constraints-frontend.md#打包与首屏性能)

## 度量口径

| 指标 | 计算方式 |
| --- | --- |
| 入口关键路径 | 从 HTML 的模块入口沿静态 import 收集 JS，单独记录入口引用的 CSS |
| 路由增量 | 从指定懒加载页面或布局出发，收集静态依赖并扣除入口已包含的 JS |
| 后台认证首屏 | 对入口关键路径、`AdminLayout` 和 `DashboardPage` 的静态闭包取并集 |
| 入口 JS 总量 | 统计各入口 `assetsDir` 下的全部 JS，包括懒加载页面和格式引擎 |
| 体积 | 静态分析报告记录产物字节与压缩体积，预算中的 gz 由分析器计算 |

静态报告由 `packages/web/scripts/bundle-analyze.mjs` 生成。实际网络请求、传输字节、页面可交互时间和 LCP 使用运行时采样。预加载、动态导入、API 请求和压缩策略都会影响运行时结果。

## 构建编排

从仓库根目录执行生产 Web 构建。用部署环境的稳定标识替换示例中的 `bundle-check`，本机 PowerShell 可先设置 `$env:VITE_DEPLOYMENT_ID = 'bundle-check'`，再执行相同的 pnpm 构建命令。

```bash
VITE_DEPLOYMENT_ID=bundle-check pnpm --filter @zenith/web run build
```

1. `tsrs -b` 完成 TypeScript 检查，`scripts/build.mjs` 读取入口清单，对每个入口设置 `ZENITH_WEB_ENTRY` 后分别构建。
2. 三个入口的 JS 分别写入 `dist/assets/`、`dist/assets-member/`、`dist/assets-approval/`。可共用的静态资源按内容哈希输出到 `dist/assets/`。
3. `scripts/precompress.mjs` 生成 `.gz` 与 `.br` 副本，供反向代理直接下发。

生产构建和 Demo 构建共用输出目录，应依次执行。开发服务器读取同一入口清单。新增入口同时登记 HTML、源码入口与预算，并核对实际分包。 [本地开发](../guide/development.md) [子路径部署与存储隔离](../guide/browser-storage-isolation.md)

## chunk 分层

`packages/web/vite.config.ts` 使用 Rolldown 的 `build.rollupOptions.output.codeSplitting.groups`，按优先级匹配模块。

| 组 | 用途 |
| --- | --- |
| `vite-runtime`、`vendor-react-core` | Vite 辅助模块和 React 核心运行时 |
| `initial-vendor`、`initial-app` | 按 `$initial` 识别入口静态可达的第三方及应用模块 |
| `vendor-<lib>` | 在 `HEAVY_LIBRARIES` 中登记的图表、编辑器、预览、地图等重型依赖，各组按页面使用范围装载 |
| `vendor-semi*` | Semi 主体及表单、Markdown、媒体子组，保留相互依赖模块的求值边界 |
| `analytics-pages`、`payment-data` | 后台的数据分析页面与支付查询、契约分组 |
| `entity-primitives`、`entity-discovery` | 共享实体元数据与按需打开的搜索、关联、时间线及关注界面 |
| `vendor-member-icons`、`vendor-approval-icons` | 会员和移动审批静态闭包之外的图标 |
| `vendor` 微 chunk 合并 | `entriesAwareMergeThreshold: 768` 合并小于 768B 的动态图标/辅助子组，减少请求数 |
| `vendor-approval-query`、`vendor-approval-pacer`、`approval-file-preview`、`approval-ui` | 移动审批入口的查询、调度、文件面板与轻量展示组件 |
| `vendor-common`、`shared-common`、`app-shared` | 高复用第三方模块、Shared 契约与工具、Web 公共逻辑 |
| `vendor` 与页面 chunk | 其余第三方按消费入口分组，页面及其私有模块按路由加载 |

### 分层边界

- 重库的 JS 与 CSS 使用同一个懒加载边界，页面按实际用途导入文件。只有指标卡的页面直接从 `components/charts/StatCard` 导入。
- 通用 Web hooks 与 Shared 契约使用独立共享组。变更分组时核对静态依赖方向与模块求值顺序，尤其是运行时读取枚举和契约定义的入口。
- 文件预览只在收到相应文件时加载渲染器。格式识别与延迟处理函数复用同一注册表，嵌套文件也按类型按需加载。 `check-preview-chunks.mjs` 检查预览壳层的静态依赖。 [文件预览组件](./file-preview.md)
- 关系缓存失效使用 `lib/entity-relation-cache.ts` 的轻量入口。统一搜索面板在用户首次打开时懒加载。

## 启动链路

```text
匿名：入口静态依赖 → 登录页

已有凭证：
  GET /api/auth/me
  并行启动 prefetchAdminShell()
    ├─ 预热 AdminLayout、DashboardPage 与动态 lucide 图标
    ├─ 预取 GET /api/menus/user
    └─ 预取 GET /api/settings/me
  会话确认 → AdminRouteShell 读取用户菜单 → AdminPageHost 按菜单分发页面
```

普通启动只以当前用户菜单树作为导航首载条件。兜底路由按需读取 `GET /api/menus/paths`，菜单管理页另行加载管理树。维护遮罩按状态加载，行为采集在空闲时初始化，MSW 仅由 Demo 入口按需引入。 [路由与菜单](./routing.md) [认证与请求](./auth-request.md)

登录页使用 `LoginField` 与独立的受控表单逻辑。找回密码与通讯录登录弹窗按需加载，业务页面中的完整 Semi Form 和编辑器等依赖留在各自页面。

数据驱动图标通过 `DynamicIcon` 或 `renderLucideIcon`，静态已知图标用具名导入。文件类型图标来自 `scripts/gen-iconify-assets.mjs` 生成的本地资源。空态插画使用 `components/EmptyIllustration.tsx` 的按需封装。

## 页面注册表

后台 `page-registry.ts` 的页面 glob 每命中一个文件，都增加一个动态入口及其预加载依赖。工作流业务表单有独立的 `business-form-registry.ts`，会员和移动审批应通过业务表单入口获得所需表单组件。 [菜单 component 字段与页面注册表](./routing.md#菜单-component-字段与页面注册表)

## 交付层

HTML 入口使用重新验证缓存策略，带哈希的静态资源使用长期缓存。容器可直接下发构建生成的预压缩资源。GitHub Release 的 Web zip 附带 `web/precompress.mjs`，部署后可生成预压缩副本。 [Docker 的 Nginx 行为](../guide/docker.md#nginx-行为) [部署说明](../guide/deployment.md#_2-nginx-配置要点)

## 度量与守卫

| 命令（`packages/web`） | 作用 |
| --- | --- |
| `pnpm run analyze:bundle` | 分析生产产物，可通过 `-- --dist <dir> --json <path> --md <path>` 指定目录与报告 |
| `pnpm run check:bundle` | 检查 `bundle-budget.json` 预算及预览 chunk 静态依赖，超限返回非零状态 |
| `pnpm run bench:runtime` | 用 Playwright 采样冷缓存登录页和已登录仪表盘，默认取 3 次运行，需可访问的预览站和本地开发 API |

运行时可传 `--url`、`--api`、`--runs`、`--latency`、`--download` 和 `--json`。记录被测提交、浏览器、网络与代理压缩配置，以相同条件比较结果。CI 在生产构建后运行 `check:bundle`。 [项目维护](../guide/contributing.md#ci)

## 当前预算 {#当前基准}

以下阈值来自 `packages/web/bundle-budget.json`。要查看本次变更后的实测值，从当前源码重新构建并生成静态报告。

| 入口 | 关键路径 JS | 入口 CSS 文件数 | 入口全部 JS |
| --- | --- | --- | --- |
| `index.html` | ≤ 8 个，≤ 345 KB gz | ≤ 4 | ≤ 880 个，≤ 49 MB |
| `member.html` | ≤ 8 个，≤ 285 KB gz | ≤ 4 | ≤ 75 个，≤ 2.2 MB |
| `approval.html` | ≤ 8 个，≤ 255 KB gz | ≤ 4 | ≤ 190 个，≤ 23 MB |

全部入口 JS 合计最多 1,160 个 chunk。后台 `AdminLayout` 增量最多 48 个文件和 730 KB gz，`DashboardPage` 增量最多 30 个文件和 680 KB gz，认证首屏去重后最多 60 个文件和 1,070 KB gz。

React Compiler 全量接入时，用同一份源码按 CI 的 sourcemap 配置构建对照。后台全部 JS 从 46.1 MB 增至 47.9 MB，`AdminLayout` 增量从 684.6 KB gz 增至 717 KB gz，认证首屏从 1,004.2 KB gz 增至 1,044.7 KB gz。三项硬预算分别从 47 MB、690 KB gz、1,020 KB gz 调至 48 MB、720 KB gz、1,050 KB gz。历史基线保留原值，六项编译器例外记录在 `packages/web/bundle-budget.baseline.json`，有效期至 2027-06-30。

v4.14.0 统一写命令与幂等（Command Kernel）接入后，Web 端公共请求层新增幂等键生成、durable 命令轮询与命令状态恢复，全量写接口契约补充 `command` 元数据；按 CI 同一配置构建实测：`index.html` 全部 JS 48.1 MB、`AdminLayout` 增量 726.1 KB gz、`DashboardPage` 增量 652.3 KB gz、认证首屏 1,057.1 KB gz、`member.html` 全部 JS 2.2 MB、`approval.html` 关键路径 236.5 KB gz / 全部 JS 22.1 MB。预算与基线例外据此校准为 `index.html` 49 MB / 730 KB gz / 1,060 KB gz、`approval.html` 240 KB gz / 23 MB，其余基线例外同步记录在 `packages/web/bundle-budget.baseline.json`。

v4.17.0 命令恢复账本与统一客户端接入后，按 CI 同一配置构建实测：`index.html` 关键路径 337.9 KB gz / 认证首屏 1,064.3 KB gz，`approval.html` 关键路径 250.3 KB gz。预算校准为 `index.html` 认证首屏 1,070 KB gz、`approval.html` 关键路径 255 KB gz，对应基线例外同步记录在 `packages/web/bundle-budget.baseline.json`。

v4.18.0 自研滑动拼图验证码接入登录首屏后，按 CI 同一配置构建实测：`index.html` 关键路径 341.3 KB gz。预算校准为 `index.html` 关键路径 345 KB gz，对应基线例外同步记录在 `packages/web/bundle-budget.baseline.json`。

v4.20.0 浏览器端 OpenTelemetry 遥测按需加载接入后，按 CI 同一配置构建实测：`member.html` 全部 JS 64 个 chunk、`approval.html` 全部 JS 167 个 chunk（各新增 2 个按需加载 chunk），均仍在硬预算内；基线例外同步放宽至 64 / 167，记录在 `packages/web/bundle-budget.baseline.json`。
