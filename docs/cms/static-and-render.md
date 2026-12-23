# 渲染与静态化

前台页面由 **React SSR**（`renderToStaticMarkup`）渲染，配合三种静态化模式与多层缓存。页面地址、静态文件名、搜索结果和后台预览均以服务端 URL resolver 的结果为准。

## 站点路由

- **域名模式**：前台按请求 Host 精确匹配站点 `domain` / `aliasDomains`，未命中回退默认站点（`isDefault`）
- **按站点标识访问**使用 `/__cms/{siteCode}/...`。该前缀跳过 HTML 静态文件和 Redis 页面缓存，有公开代次时仍读取该代次。查看工作稿、候选和线上内容，使用后台预览工作台选择对应版本。
- **多域名**：同一站点绑多个域名走 `aliasDomains`；设备差异由响应式主题的 CSS 断点解决，不做服务端 UA 分支（静态产物按 URL 缓存，按 UA 分叉要么废掉 CDN 缓存、要么产生重复内容）。若确需 PC/移动两套完全不同的前台，建子站点 + 站群映射分发

## URL 规则

| 页面 | URL |
|------|-----|
| 首页 | `/`（可被「页面搭建」isHome 页面接管） |
| 栏目列表 | `/{channelPath}/`，分页 `/{channelPath}/index_{n}.html` |
| 内容详情 | `/{channelPath}/{归档目录}{idOrSlug}.html`，正文多页 `/{channelPath}/{归档目录}{idOrSlug}_{n}.html`；内容设了 `.html` 结尾的 `staticPath` 时改用该相对路径（分页在扩展名前追加 `_{n}`）。归档目录见「详情页目录归档」 |
| 标签聚合 | `/tag/{slug}/` |
| 搭建页面 | `/p/{slug}/`，或页面自定义的 `path`（如 `/about.html`、`/zh/about/`） |
| 互动问卷 | `/interaction/{code}/` |
| 搜索 | `/search?q=`（永远动态） |
| 草稿预览 | `/__cms/{siteCode}/preview/{id}?rid=&gid=&exp=&sig=`（绑定修订与授权的签名校验） |
| 主题样式资产 | `/_assets/theme.{hash}.css` |
| 前台岛脚本资产 | `/_assets/islands.{hash}.js`（全站同一份，`type="module"` 外链） |
| 站点资源 | `/sitemap.xml`、`/robots.txt`、`/rss.xml`、`/{channelPath}/rss.xml` |

## 静态化三模式

站点 `staticMode` 决定渲染策略：

| 模式 | 行为 | 适用 |
|------|------|------|
| `dynamic` | 纯 SSR + Redis 页面缓存；公开内容变更会清理该站点页面与 sitemap/RSS 缓存 | 内容高频变化 |
| `hybrid`（默认） | 优先读取有效静态文件，缺失时使用 SSR。未激活公开代次的站点可在快照事务结束、通过写入围栏校验后回写。已有公开代次的站点从该代次 SSR 兜底 | 通用推荐 |
| `static` | 发布构建阶段生成静态文件，缺失时由 SSR 兜底 | 优先交付静态产物 |

静态构建目标包括首页、栏目分页（上限 50 页）、站内详情及正文分页、标签首页、搭建页、`sitemap.xml`、`robots.txt` 和站点 RSS。外链栏目与外链内容走链接跳转。写入采用临时文件加原子重命名。未激活代次的产物在 `{siteCode}/`，候选部署在 `{siteCode}/generation-{id}/`。封印后的目录保持只读，公开请求产生的 SSR 兜底结果直接返回。

Dynamic 模式的 Redis 页面缓存以 `cms:page:{siteId}:{epoch}:{path}` 绑定站点和缓存版本。公开变更递增 epoch 并清理旧 key，使并发读取和写入遵守当前缓存版本。

### 栏目级静态化开关

栏目 `staticMode` 可逐栏目覆盖站点设置：

| 值 | 行为 |
|------|------|
| `inherit`（默认） | 跟随站点 `staticMode` |
| `dynamic` | 本栏目**不产出**任何静态文件（列表页、详情页均走 SSR），站点其余栏目不受影响 |
| `hybrid` / `static` | 覆盖站点设置，语义同上表 |

生效点：增量刷新（`refreshContentStatic`）、快照发布（`applyCmsContentPublishSnapshot`）、栏目重建与全量构建（`buildSiteStatic`）。切换栏目静态模式会提交发布任务；任务按新模式生成或删除对应产物。链接型栏目（`type=link`）本来就不生成静态文件，不展示该选项。

### 发布时重建页数上限

站点 `settings.maxPageOnContentPublish`（内容策略）限制**单条内容发布/更新**时重建所属栏目的列表页数（默认 `0` = 全部重建，上限同 50 页）。仅作用于增量刷新路径；栏目级重建与全量构建始终生成全部分页。超出页数的历史分页文件仍会正常清理，不会残留。

### 详情页目录归档

栏目 `detailPathRule` 决定详情页静态产物落在栏目路径下的哪一级子目录，用于把海量内容打散、避免单目录文件过多：

| 规则 | 产出目录（以栏目 `news`、发布于 2026-07-05 的内容 #42 为例） |
|------|------|
| `none`（默认） | `/news/42.html` |
| `year` | `/news/2026/42.html` |
| `month` | `/news/2026/7/42.html` |
| `date` | `/news/2026/7/5/42.html` |
| `dateStr` | `/news/2026-07-05/42.html`（补零，目录名等宽便于排序） |
| `idHash` | `/news/2/42.html`（`id % 10` 分 10 桶，不依赖时间） |

优先级与边界：

- 内容自填 `staticPath` **完全绕过**本规则
- 日期类规则取 `publishedAt`，未发布时回退 `createdAt`；两者都缺失则退化为不归档，不会产生 `undefined` 目录
- 规则由 `contentUrl()` 统一计算，静态化写文件与模板生成链接共用同一函数；内容接口额外返回 `canonicalUrl`，后台预览使用 `previewUrl`，调用方不应自行拼接路径

> 栏目路径或归档规则随配置发布单激活。激活后公开入口按当前代次提供新路径，需要保留原入口时在「SEO 管理 → 301 重定向」配置跳转。

### 孤儿产物清扫

完整构建收集生成或复用的路径，按 `pathToStaticFile` 统一映射后清扫当前构建目录内的孤儿文件。使用路径游标续跑或取消时跳过清扫。路径级刷新按快照中的 `deletePaths` 删除对应文件。已封印的代次目录由[部署保留策略](./publication-generations#交付和运行边界)回收。

### 页面区块展示条件的静态安全策略

页面搭建可选择 `always`（所有访客）、`guest`（仅游客）、`member`（仅登录会员）和 `vip`（仅有效 VIP 会员），并可组合时间窗。非 `always` 受众或设置 `startAt/endAt` 时，页面写入自动标记 `requiresDynamic=true`：

- 全量/增量静态构建删除并跳过该页面的静态文件，hybrid miss 也不回写，共享 Redis 页面缓存同样跳过。
- 首次导航只渲染游客可见区块；浏览器若存在会员 token，会用当前页面 URL 携带会员 `Authorization` 请求头发起 `no-store` 请求，服务端经 optional member auth 重新渲染会员版本后替换文档。
- 动态受众页面使用 `private, no-store` 与 `Vary: Authorization, Cookie`。JWT、JTI 黑名单、Redis 会话或会员状态任一校验失败均保留游客版本。
- VIP 区块在服务端按已认证的会员 ID 和准确的租户归属核对有效会员及 VIP 到期时刻，再决定是否解析、渲染该区块。受保护区块只通过页面 SSR 展示。区块中引用的文章、图片、附件等独立资源仍由各自的访问权限管控。
- 时间条件在服务端过滤。仅所有区块均向所有访客展示且无时间窗的页面进入静态产物。

### 公开聚合的状态边界

栏目列表、首页、标签页、相关阅读和上一篇/下一篇使用 `published + 未回收 + 未归档 + 未过期` 作为内容条件；内容详情在主栏目自身及全部祖先栏目有效启用且内容已发布、未回收、未过期时按规范 URL 渲染，已归档详情仍可直达但不会进入聚合位。`expireAt` 同时参与请求时的公开可见性判断，并由每分钟周期任务转为 `offline`，因此任务尚未执行前也不会继续公开到期内容。

Theme API 的内容来源按 `published + 未回收 + 未归档 + 未过期` 读取，并始终要求主栏目自身及全部祖先栏目有效启用；指定 `channelCode` 时还要求栏目属于本站。已发布页面部件的 `content` 来源同样使用该有效栏目集合，来源失效时只保留仍可解析的条目；主题作者不得把部件来源当作独立的权限边界。

站点级 sitemap 与站点级/栏目级 RSS 由渲染服务生成并缓存 10 分钟；对每条内容检查其主栏目自身及全部祖先栏目有效启用，栏目级 RSS 另要求请求栏目自身及全部祖先栏目有效启用，并且只收录满足 `published + 未回收 + 未归档 + 未过期` 的站内内容。发布任务会清理对应 Redis 元数据 key；客户端/CDN 仍受其 HTTP 缓存策略与主动 purge 结果约束。

### 聚合读取的列投影与导语

`cms_contents` 一行里 `body`（富文本）与 `search_vector`（正文前 2 万字的 tsvector）各占几十 KB，`extend` / `media_data` / `attachments` 也可能很大。所有返回多行的读路径都只取 `services/cms/cms-content-columns.ts` 定义的投影：

| 投影 | 内容 | 使用者 |
| --- | --- | --- |
| `cmsContentListColumns` | 全部列去掉 `body` / `search_vector` / `attachments`（保留 `extend` / `media_data`：列表要显示 showInList 模型字段与图集张数 / 媒体类型） | 栏目分页、首页区块、标签页、Theme API 与页面区块取数、部件内容源、RSS、Open API 列表 / 游标 / 增量同步、后台内容列表（另带 `attachments` 做附件计数） |
| `cmsContentLinkColumns` | `id / siteId / channelId / title / slug / staticPath / externalLink / publishedAt / createdAt` | 上一篇 / 下一篇、相关文章 |
| 全行 | 含正文 | 详情页、草稿预览、Headless 详情、写入路径 |

导语来自 **`excerpt` 生成列**：PostgreSQL 在写入 `body` 时自动维护正文纯文本的前 400 字符（去标签、还原常见实体、去 `[分页]` 标记、折叠空白），任何写入路径（编辑、复制、投稿、采集、分发、导入、种子）都不需要也不能手工维护它。列表项、搜索结果摘要、RSS `description` 统一经 `listSummaryOf(row, maxLength)`：手填 `summary` 优先，否则取 `excerpt`；列表截 120 字、搜索与 RSS 截 400 / 300 字。

Open API 的 `include=body|extend|attachments` 控制这三列是否进入 `SELECT`。全站静态构建的计划只装载 URL 所需的列，按 100 篇一批读取待渲染内容的 `body` 计算分页数。

索引：公开可见谓词（`status='published' AND deleted_at IS NULL AND archived_at IS NULL`）上有两个部分索引 `(site_id, published_at DESC, id DESC)` 与 `(channel_id, published_at DESC, id DESC)`，分别服务站点级时间序（首页最新 / 推荐、RSS、标签页、Open API 默认排序）与栏目级时间序（上下篇、栏目 RSS、栏目区块）；`expire_at > now()` 不可进部分索引谓词，留给扫描过滤。栏目分页的排序键以置顶 / 权重 / 排序值开头，走 top-N 排序，目标栏目条件放在 OR 的第一分支、「有效栏目」约束只落在副栏目聚合分支，使扫描量随栏目内容数而非站点内容数增长。

读路径性能可用 `packages/server/scripts/bench-cms-lists.ts` 量测，原始结果保存在 `docs/backend/perf/`。搜索按 `ts_rank_cd` 对命中行排序，读取 `search_vector` 的成本需与列表的列投影分别观察。

## 增量刷新

内容修订和公开配置通过发布单构建候选，激活后切换公开代次。保存配置会归入发布草稿。显式全量重建通过任务中心 `cms-publish-build` 按提交时的配置准备发布单并提交候选构建。运行时下线、撤下、授权变化和评论过审等动作可独立影响可见性或触发定向刷新。公开缓存的收敛、CDN 刷新和路径验证见[发布单与公开代次](./publication-generations#交付和运行边界)。

## 缓存分级与协商缓存

公开 SSR 响应与新写入的 Redis 页面缓存按页面类型设置 TTL。

| 页面类型 | dynamic 模式 Redis TTL / Cache-Control max-age |
|----------|------------------------------------------------|
| 详情页 | 600s |
| 首页 / 单页 | 300s |
| 栏目列表 | 180s |
| 其他 | 60s |

公开静态文件与 Redis 页面缓存命中时使用 60 秒 HTTP `max-age`。可缓存 HTML 带弱 ETag，`If-None-Match` 匹配时返回 304。`X-Cms-Cache` 用于区分 `static`、`redis` 和 `dynamic-audience`。浏览器与 CDN 按 `Cache-Control` 管理各自的缓存，异步刷新状态可在发布中心查看。

HTML 生成时将代次、发布单、可见性版本和 ETag 放入文档开头的注释。源站在命中时读取这一段并与当前交付快照比对。复用构建产物时会按目标代次重写交付标记和 ETag。升级后重新构建公开站点即可恢复静态命中，缺少交付元数据的旧产物回退到现场渲染。动态页面缓存使用新命名空间。

正式页面由采集脚本上报 `cms.page_view`，服务端受理时在同一事务累加 `cms_contents.view_count`。静态命中、Redis 命中和 SSR 共用采集链路与去重规则，见[行为采集与访问统计](./telemetry)。

### 代次交付

正式产物按站点代次目录存放（`{siteCode}/generation-{id}/`），站点当前代次指针 `cms_site_generations.active_generation_id` 决定读取哪一份；激活与回滚在站点锁内原子换指针，不会出现半个站点的新旧混排。公开读取在请求开始时固定代次（短 `REPEATABLE READ` 只读事务 + 受控 `search_path`），因此一次请求内的列表、详情与聚合取自同一快照。

代次读取叠加运行时门禁。内容撤下、素材授权变化、问卷关闭以及表单或广告停用影响公开请求时，服务端按当前定义和运行时状态重新渲染，绕过共享 HTML 缓存。广告和问卷的投放时间窗也参与判定。完整构建与激活顺序见[发布单与公开代次](./publication-generations)。

### 发布修订与产物新鲜度

整站/主题公开快照任务使用站点 `publicRevision`：任务提交时记录 `themeRevision`、`templateRefsRevision` 和 `publicRevision`，产物记录同一公开修订号；worker 在站点发布锁内复验，过期或失败任务不得写入、删除或覆盖当前修订的产物。首页、标签、sitemap、RSS、robots 等聚合产物按站点公开修订校验。路径级增量产物即使记录提交时的 `publicRevision` 供审计，也不以它作为全站失效条件。

内容、栏目和搭建页面的路径级任务使用对象版本、路径快照和引用关系校验。未激活代次的 `hybrid` 站点在 SSR 快照事务结束后复查站点修订、缓存 epoch 和文件围栏，再回写有效结果。已激活代次按部署清单交付，任务和产物状态在发布中心查看。

## 主题与模板解析

前台外观由**主题**决定（内置 `default` / `docs` / `gov-portal` / `magazine` / `news-portal` 五套，全部为仓库内 React TSX 组件，服务端 SSR 渲染）。主题体系——主题注册、样式资产、Theme API 首页取数、主题参数（settingsSchema）、变体模板与解析链、共享组件、模型字段消费、部件插槽——完整说明见 **[主题与模板开发](./themes)**。

与渲染管线相关的几个事实：

- 站点切换主题时服务端校验主题已注册并原子递增 `themeRevision`；整站/主题发布任务同时携带 `templateRefsRevision` 与 `publicRevision` 做**过期栅栏**，执行中发现任一修订变化即失效退出
- 模板解析链为 内容/栏目级覆盖 → 站点有效 `defaultTemplates`（经站群继承 resolver）→ 主题默认；主题升级导致的失效模板引用在站点保存时自动摘除（自愈机制见[主题文档](./themes#变体模板与解析链)）
- 正式渲染输出 `/_assets/theme.{hash}.css` 指纹外链，文件缺失时由前台 `_assets/` 路由现场生成；整站孤儿清扫保留 `_assets/` 目录。主题配置中的链接值仍必须遵守 CMS 安全 URL 约定，不能把任意协议字符串传给模板。
- 前台交互脚本通过 `/_assets/islands.{hash}.js` 外链交付。模板输出挂载容器和 `data-*` 配置，暗色初始化使用固定的头部脚本。候选部署的审阅预览只显示 HTML 和样式。详见[主题文档 · 前台交互脚本](./themes#前台交互脚本-islands)。

## 页面部件与主题插槽

「页面部件」（`/cms/widgets`，权限 `cms:widget:list|create|update|publish|offline|delete|bind`）是可复用的内容块：在一处维护榜单/推荐位，多个页面位置引用。部件变更通过任务中心按引用索引刷新受影响页面；需要更新站点级公开修订时同时提交站点发布任务，任务完成前不会暴露半成品。

### 数据与状态

- 类型目前为 `manual-list`（手工榜单）；条目来源三种：`manual`（手填标题/链接）、`content`（引用站内已发布内容）、`channel`（引用启用中栏目的最新内容，**实时来源**——渲染时动态取数）
- **草稿/发布双份数据**：编辑改 `draftData`（`draftRevision` 乐观锁，版本不符 409）；「发布」将草稿快照为 `publishedData`，前台只渲染发布快照。状态机 `draft → published → offline`，下线后可再发布
- 引用校验：条目引用的内容必须已发布、未回收、未归档、未过期，且主栏目自身及全部祖先栏目有效启用；反向地，**删除内容 / 停用栏目时若仍被已发布部件引用会被 409 阻断**，需先下线或调整部件
- 展示模板（renderer）：`list-sidebar`（侧栏榜单）/ `list-grid`（网格卡片）/ `list-carousel`（轮播），部件设默认模板，引用处可覆盖
- 表：`cms_widgets` / `cms_widget_refs`（被引用索引，`ownerType: page | theme_slot`）/ `cms_widget_source_refs`（实时来源反向索引）

### 两种引用位置

| 引用方式 | 说明 |
|---|---|
| 页面搭建 `widget-ref` 区块 | 搭建页面中插入部件（`ownerType=page`），随页面静态化输出 |
| 主题插槽绑定 | `PUT /api/cms/widgets/slots/{slotKey}`（权限 `cms:widget:bind`），把**已发布**部件绑到主题声明的插槽上；插槽清单由主题注册表 `widgetSlots` 声明（五套内置主题均提供 `home.sidebar` 首页侧栏），并校验部件类型与模板是否适用 |

编辑页提供 `GET /{id}/preview`（草稿/发布态渲染预览）与 `GET /{id}/refs`（引用位置清单）；列表以 `referenceCount/impactCount` 展示引用面，达到高扇出阈值（20 个引用位置）标记 `highFanout` 提醒操作影响面。

### 定向刷新

部件发布/下线（含批量任务 `cms-widget-batch`）自动提交任务中心刷新；按引用索引重建受影响页面与相关首页的静态产物，并通过统一站点缓存失效入口递增 cache epoch、清理旧页面 key。关联的整站/主题任务仍由站点 `publicRevision` fence 保护，部件定向任务按页面与来源索引快照校验。连续来源变更按任务幂等键合并，`content`/`channel` 来源经 `cms_widget_source_refs` 反查后只刷新确有引用的站点和页面；任务完成前不覆盖旧的有效产物。
