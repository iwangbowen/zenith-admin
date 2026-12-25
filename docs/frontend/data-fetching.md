# 数据获取与服务端状态

前端所有可缓存服务端数据（列表、详情、下拉源、统计等）统一由 [TanStack Query v5](https://tanstack.com/query) 管理。`utils/request.ts` 只负责传输层能力（token 注入、401 刷新、统一错误提示、二进制读取等），页面不手写 `loading` / `data` state 与 `fetchXxx` 拉取函数。

::: tip 缓存一致性契约不在本页
「mutation 该失效哪些 key、key 树怎么设计、手写 mutation 什么时候不能回填详情、失效行为怎么测」这类可机械核对的规则，统一维护在 [`query-cache.md` → 缓存一致性契约](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/query-cache.md#缓存一致性契约)，硬性约束条目在 [`constraints-frontend.md` → 缓存与 query key](https://github.com/zenith-foundry/zenith-admin/blob/master/.agents/skills/zenith/references/constraints-frontend.md#缓存与-query-key)。

本页只讲分层结构、基建 API 与页面写法，避免同一规则多处维护。
:::

## 分层结构

```text
packages/web/src/
├── lib/query.ts            # queryClient 单例 + unwrap + toQueryString + compactQuery + LOOKUP_STALE_TIME + createLimiter
├── lib/contract-query.ts   # 契约调用层：api / useApiQuery / useApiMutation / useSaveMutation / createResourceQueries
├── lib/api-conformance.test.ts  # 字面量 URL 对照服务端路由快照
├── hooks/useListPage.ts    # 标准分页列表页：useListSearch + useFilterQuery + 域 useList + listTableProps 一次接好
├── hooks/useListSearch.ts  # 列表搜索状态：draft/submitted + 分页 + 查询必回源（非标准页直接使用）
├── hooks/useFilterQuery.ts # 已提交筛选 → 契约查询参数：compactParams 后按内容稳定引用
├── hooks/useEditModal.ts   # 新增/编辑弹窗编排：校验/提交/提示/关闭/表单重挂载（壳由 components/EditFormModal 承接）
├── hooks/queries/          # 后台域 hooks：每个业务域一个文件
├── utils/request.ts        # 后台 request 实例
└── member/
    ├── lib/member-query.ts # 会员端独立 QueryClient
    ├── hooks/queries.ts    # 会员端域 hooks
    └── utils/member-request.ts
```

后台 `QueryClientProvider` 在 `main.tsx` 挂载并包裹 `AuthProvider`。会员前台和移动审批分别使用 `memberQueryClient`、`approvalQueryClient`，后者在 `approval/lib/query-client.ts` 声明。 [认证与请求](./auth-request.md)

退出、切换或添加账号成功时，`AuthProvider` 取消并清理身份相关的查询与 mutation 缓存，公开配置使用 `auth-public`。访问授权变化由 `invalidateCurrentUserAccess(qc)` 失效会话、用户菜单和生效的脱敏权限，菜单结构变化时传第二参数 `true`。 [路由与菜单](./routing.md#权限变更即时生效)

## 基建（lib/query.ts）

| 导出 | 说明 |
| --- | --- |
| `queryClient` | 后台全局单例。默认 `staleTime: 30s`、`retry: false`、`refetchOnWindowFocus: false`；mutation 默认不重试 |
| `unwrap(res)` | 解包统一响应：`code !== 0` 时抛 `ApiError` |
| `ApiError` | 携带业务 `code` 和可选 `retryAfterSeconds` 的错误类型 |
| `toQueryString(params)` | 构建查询串，过滤 `undefined` / `null` / 空字符串，非空时带 `?` 前缀 |
| `compactParams(params)` | 过滤 `undefined` / `null` / 空串、保留 `0` / `false`，**保留键类型**；页面内经 `useListPage({ toQuery })` 或 `useFilterQuery({ … })` 使用（同内容同引用），纯函数形态只用于 hook 之外的导出 / 深链工具函数 |
| `compactQuery(params)` | `compactParams` 的弱类型形态（`Record<string, T>`），用于拼查询串或透传非契约通道 |
| `LOOKUP_STALE_TIME` | 5 分钟，用于字典、部门树、用户下拉源等低频 lookup |
| `createLimiter(max)` | 轻量并发信号量，限制同类请求并发数 |

## 基建（lib/contract-query.ts）

所有服务端调用由 `@zenith/shared/{域}` 的契约操作驱动：URL、方法、参数与响应类型来自契约，域 hooks 与页面不书写 `/api/...` 字面量。

| 导出 | 说明 |
| --- | --- |
| `api(op, input?, options?)` | 单次调用，返回解包后的 `data`；`input` 为契约输入 `{ params?, query?, headers?, body? }`（`headers` 段仅当契约声明了业务请求头时存在，自动并入请求头，不参与 query key），`options` 为请求选项（`silent`、`client` 等） |
| `apiRaw(op, input?, options?)` | 同 `api`，但返回完整响应信封 `{ code, message, data }` 且不抛业务错误：供需要 `message`（结果文案）、非零 `code` 分支或额外信封字段（限流倒计时）的调用使用，如登录 / 注册 / 验证码、清除限流额度和解除封禁等 |
| `urlOf(op, { params?, query? })` | 契约操作 + URL 相关输入段 → 完整 URL；带 body 的操作也只需 params / query（`request.postForm(urlOf(op), formData)`、`<Upload action>`、下载链接） |
| `contractKey(op, input?)` | 查询 key：`[资源键, 操作名, input]`；省略 input 得到该操作的公共前缀（`invalidateQueries` / `useListSearch({ listKey })`）；传部分输入（如只有 `params`）得到该输入子集的前缀。`createResourceQueries` 的 `keys` 也由它生成 |
| `apiQueryOptions(op, input?, options?)` / `useApiQuery(op, input?, options?)` | 可缓存查询；`options` 透传 TanStack Query 选项（`enabled`、`staleTime`、`placeholderData`、`refetchInterval`…），`select` 可改变返回数据形状（缓存与 key 仍是契约响应） |
| `useApiMutation(op, { invalidate, requestOptions, ...mutationOptions })` | 变更；变量即契约输入，`invalidate(qc, output, variables)` 负责失效。第二个类型参数 `TVariables extends InputOf<Op>` 允许变量携带失效上下文（如被移动节点的原目录），额外字段只传给 `invalidate`、请求前剥离 |
| `useSaveMutation(createOp, updateOp, { invalidate, requestOptions, ...mutationOptions })` | 非标准命名的新增 / 编辑对：变量 `{ id?, values }`，无 id 走 `createOp`、有 id 走 `updateOp`（路径参数 `id`）；`values` 接受 create / update 入参的部分形态，`invalidate(qc, saved, vars)` 负责失效 |
| `createResourceQueries(contract, options?)` | 标准 CRUD 契约组的 `keys` 与 `useList` / `useDetail` / `useSave` / `useDelete` / `useLookup` |

`createResourceQueries` 依赖契约操作命名：`list`（分页）必填；`detail` / `create` / `update` / `remove` / `removeBatch`（多条删除走 `/batch`）/ `all`（下拉源）均可选，声明了才提供对应 hook（未声明 `detail` 时不提供 `useDetail`，实体类型取列表项）。主键类型依次取 `detail` / `update` / `remove` 的路径参数 `id`（`idParam` → number，`z.object({ id: z.string() })` → string），`useDetail` / `useSave` / `useDelete` / `keys.detail` 随之推导。
`keys.lists / list(params) / detail(id) / lookup` 就是对应操作的 `contractKey`（`keys.all` 为资源根 `[resourceKeyOf(basePath)]`），工厂之外按契约操作预取 / 失效同一缓存无需换 key。

| 选项 | 说明 |
| --- | --- |
| `onSaved` / `onDeleted` | 保存 / 删除成功后的跨域联动失效 |
| `listStaleTime` | 覆盖列表查询 staleTime |
| `requestOptions` | 请求选项，如 `{ client: memberRequest }` 切换到会员端请求实例 |

工厂固定失效契约：保存后失效 `detail(saved.id)`、`lists` 与（契约声明 `all` 时）`lookup`；删除后 `removeQueries(detail(id))`，再失效 `lists` 与 `lookup`。

```ts
import { xxxContract } from '@zenith/shared/{域}';
import { createResourceQueries, useApiMutation } from '@/lib/contract-query';

export const {
  keys: xxxKeys,
  useList: useXxxList,
  useDetail: useXxxDetail,
  useSave: useSaveXxx,
  useDelete: useDeleteXxxs,
  useLookup: useAllXxxs,
} = createResourceQueries(xxxContract);

/** 其余操作：变量即契约输入 */
export const useAssignXxxMenus = () =>
  useApiMutation(xxxContract.assignMenus, {
    invalidate: (qc, _output, { params }) => void qc.invalidateQueries({ queryKey: xxxKeys.detail(params.id) }),
  });
```

仍以字面量书写 URL 的调用由 `lib/api-conformance.test.ts` 对照服务端路由快照校验，服务端尚无端点的调用登记在 `lib/api-conformance.allowlist.ts`。

### 限流与 503 分类

请求客户端收到 429 时读取秒数形式的 `Retry-After`，按 `retryAfterSeconds` 向调用方暴露退避建议；额度不是预约结果，不能保证等待后一定成功，也不因此自动重放非幂等写操作。

启用维护处理的客户端仅将同时携带 `X-Zenith-Error: maintenance` 的 503 识别为全站维护。`rate-limit-unavailable` 或未带维护标识的 503 保留服务不可用语义，不派发维护事件。401 刷新遇到限流或临时服务故障时保留凭证，按暂时失败处理。响应头约定见[接口限流](../backend/rate-limit.md#redis-与-http-响应)。

## 域 hooks 约定

- 每个业务域一个文件，命名与 API 资源一致（如 `users.ts`、`payment-orders.ts`）
- `params` 只放可序列化值；`Date` 先转成 API 字符串，空字符串筛选项映射为 `undefined`
- 下拉源复用所有者域 hook，例如 `useAllUsers`、`useFlatDepartments`、`useDepartmentTree`、`useMenuTree`、`useAllRoles`、`useAllPositions`、`useDictItems`
- `queryFn` 引用的、会影响响应数据的变量必须进入 `queryKey`
- Oxlint 插件 `oxlint-plugin-query`（TanStack Query 规则）已启用；多查询聚合使用 `useQueries` 的 `combine`，且 `combine` 必须是 `useCallback` 记忆化的函数并返回**普通对象 / 数组**：TanStack 只在 `combine` 引用或底层结果变化时重跑它，并用 `replaceEqualDeep` 对普通对象做结构共享；内联函数每次渲染都重跑，`Map` / `Set` 不参与共享，聚合结果的引用就每次都变，下游一切 memo 随之失效（参考 `hooks/queries/report-designer.ts`）
- 成功提示由页面编排层负责；错误提示默认由 request 层处理，`silent` 调用需自行补提示

## 列表页模式

标准分页资源将 `contract` 和对应域的 `useList` 交给 `useListPage()`。筛选类型与列表 key 由 `contract.list` 派生。分页子列表可以传 `op: contract.events` 一类操作，沿用同样的接线。默认筛选用 `defaults` 指定，固定作用域通过 `params` 传入。

可独立访问的后台列表声明 `urlKey`。单列表页可用 `list`，同页多列表应使用不同的业务名，例如 `accounts`、`journals`。已提交的筛选、分页和排序由共享列表 hooks 根据「列表状态同步到地址栏」偏好写入 URL 或保存在当前页面实例。编辑中的输入保留在草稿中。服务器分页的 `useServerTableSort` 和客户端排序表格的 `clientSortKey` 使用所属列表的同一个 key。单独使用 `useListSearch` 或 `usePagination` 时也通过 `urlKey` 接入。

`<key>.filters` 保存筛选对象，`<key>.page`、`<key>.pageSize`、`<key>.sortBy`、`<key>.sortOrder` 保存列表导航状态。契约模式复用 query schema。映射模式通过 `defaults` 声明可恢复字段，可选字段也要声明，或者通过 `urlFields` 显式校验领域枚举和复杂值。自定义列表筛选在 `usePageSearch` 中用 `<key>.<field>` 声明，业务作用域（例如站点）用独立字段并在切换时重置受影响列表的页码。`filter.<id>` 由看板保留。即时搜索可用 `useListKeyword(key)`，使用 `<key>.keyword`，开启同步时替换当前历史条目。

提交查询、改变排序和改变每页条数时，将所属列表切回第一页。多个列表共用已提交筛选时，在搜索选项的 `resetPageKeys` 声明需要一起重置的列表，切换页签时恢复各自的分页和排序。开启同步时可以复制当前地址分享视图。页面提供「分享视图」按钮时，通过 `useListShareHref` 生成包含当前已提交状态的链接。一次性详情或筛选入口使用 `useListDeepLink`，校验通过后提交筛选或切换页签，并移除入口参数。没有有效入口值时只移除入口参数。切回标签与重新挂载的行为见[标签页与页面缓存](./routing.md#标签页与页面缓存)。

临时弹窗、资源选择器、任意 SQL 工作区和无限滚动的加载进度由组件管理。无限滚动列表的已提交筛选也遵循列表同步偏好。

返回值包含已提交筛选 `filterQuery`、列表结果 `listQuery`、表格 `tableProps` 和工具栏绑定。导出使用 `filterQuery`，需要站点或账号作用域时一同传入相应上下文。

```tsx
const page = useListPage({
  urlKey: 'list',
  contract: xxxContract,
  useList: useXxxList,                                   // createResourceQueries 派生的域 hook，模块级稳定
  // defaults: { status: 'enabled' },                    // 初始筛选（重置回到这里）
  // params: { siteId },                                 // 契约必填的作用域参数：原样传给 useList，不经 compact
  // enabled: siteId !== undefined,
  // table: { rowSelection, empty: '暂无数据' },
});

// 筛选控件由契约 query 的 x-filter 语义派生：keyword → 搜索框（占位 = 「搜索 + 匹配字段」），enum → 下拉（标签取契约声明的字典 / options），
// bool → 是 / 否，id → 数字，成对时间端点 → 范围选择器；专用控件走 overrides，契约之外的手写控件走 extraFilters
<ListSearchToolbar page={page} filters={['keyword', 'status', ['startTime', 'endTime']]} create={…} actions={…} />
<ConfigurableTable<Xxx> columns={columns} {...page.tableProps} />
<ExportButton entity="system.xxxs" query={page.filterQuery} permission="system:xxx:export" />
```

搜索状态不是契约 query 形状（客户端派生条件、字段改名、日期只到天）时用**映射模式**：`urlKey` + `defaults` + `listKey: xxxKeys.lists` +
`toQuery: (s) => ({ … })`（结果即 `filterQuery`），工具栏用槽位写法 `keyword={<KeywordInput {...bindKeyword('keyword')} />}` /
`filters={…}` / `onSearch` / `onReset`。

`bind(key)` / `bindKeyword(key)` / `bindRange([start, end])` 是受控筛选控件的标准绑定；控件回传类型比字段宽时传 `parse` 收窄：
`bind('status', (v) => enumValueOf(XXX_STATUSES, v))`。
`Checkbox` 等非 `value` / `onChange` 形态的控件才用 `setField(key)`（如 `(e) => setField('archived')(!!e.target.checked)`），一次改多个字段才用 `setDraftParams`。
`applySearch(params)` 用于点击部门树、标签、收藏开关、保存视图等不经过输入框的筛选；它同步更新 draft 与 submitted，回到第一页并失效列表。不要暴露 `submittedParams` 的裸 setter。

树形 / 不分页 / 客户端过滤、一页多列表、列表 hook 第二实参不是 `enabled` 等非标准形态退一层直接用 `useListSearch` + `useFilterQuery`，
表格用 `listTableProps(listQuery, { pagination: buildPagination })`：

```tsx
const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
  useListSearch<SearchParams>({ urlKey: 'list', defaults: defaultSearchParams, listKey: xxxKeys.lists });
const filterQuery = useFilterQuery({ keyword: submittedParams.keyword, status: enumValueOf(XXX_STATUSES, submittedParams.status) });
const listQuery = useXxxList({ page, pageSize, ...filterQuery }, { refetchInterval: hasActive ? 3000 : false });

<ConfigurableTable<Xxx> columns={columns} {...listTableProps(listQuery, { pagination: buildPagination })} />
```

### 表头排序

可排序表头一次应用一列。连续点击同一列会依次升序、降序和取消排序，切换到另一列时从该列的升序开始。

服务端分页的列表从领域契约导入排序字段，通过 `useServerTableSort` 将表头状态接入查询。
`sort` 经 `extraQuery` 合并到 `useListPage` 的请求参数和查询键。使用 `useListSearch` 的页面将 `...sort` 传给对应的域查询 hook。

```tsx
const urlKey = 'list';
const { sort, sortColumn, changeSort } = useServerTableSort(xxxSortFields, { urlKey });
const page = useListPage({ urlKey, contract: xxxContract, useList: useXxxList, extraQuery: sort });
const columns: ColumnProps<Xxx>[] = [
  { title: '名称', dataIndex: 'name', minWidth: 180, ...sortColumn('name') },
  { ...createdAtColumn, ...sortColumn('createdAt') },
];

<ConfigurableTable<Xxx>
  columns={columns}
  onChange={changeSort}
  {...page.tableProps}
/>;
```

配置 `defaultSort` 时，字段和方向应与服务端默认单字段排序一致。复合默认序或未展示的默认排序字段省略此选项。
取消表头排序时，查询省略 `sortBy` 和 `sortOrder`，由服务端应用列表默认顺序。

接口一次返回全量数据时，为列设置 `sorter`，使用 `numberSorter`、`textSorter`、`dateTimeSorter`、
`booleanSorter` 或 `enumSorter` 从记录读取原始值。可独立访问的列表为 `ConfigurableTable` 传 `clientSortKey={urlKey}`，
复用所属列表的 URL 参数。日期列等公共列支持 `sortable` 选项。全量数据表格开启内置分页时使用同一个 `clientSortKey`，
仅需同步分页的表格传 `clientPaginationKey={urlKey}`。客户端先对筛选后的完整数组排序，再取当前页。

`ConfigurableTable` 自动为可排序列启用 `showSortTip`。本地非受控排序使用 Semi 原生提示；列传入 `sortOrder` 时，Semi 会关闭原生提示，
公共组件通过表头的 `title` 提示下一次点击的动作，点击行为与图标仍由 Semi 渲染。直接使用 Semi `Table` 的场景（例如报表组件）从 `@/utils/table-sorters` 导入 `withTableSortTips`，传入 `columns={withTableSortTips(columns)}`。

## 弹窗 / 抽屉懒加载

新增/编辑弹窗统一用 `useEditModal`。它负责打开状态、详情懒加载、表单校验、保存、成功提示、关闭与表单重挂载。

```tsx
const modal = useEditModal<Xxx, Partial<CreateXxxInput>>({
  entityName: '示例',
  save: useSaveXxx(),
  useDetail: useXxxDetail,
  defaults: { status: 'enabled' },
});

// EditFormModal = AppModal({...modal.modalProps}) > Spin(detailLoading) > Form(key=formKey, formProps)；
// title / okText / width 作属性覆盖，Form 之前的说明传 header，Form 额外属性传 formProps；抽屉形态用 EditFormSheet
<EditFormModal modal={modal} width={660}>…字段…</EditFormModal>
```

注意：React 的 `key` 不能通过 spread 传入，必须显式写在 `<Form key={modal.formKey} ...>` 上。少数自持表单实例的页面可直接复用 `formRemountKey(id, detail)`。

`beforeSave` 用于跨字段校验或载荷转换；需要中断提交时先给用户提示，再调用 `abortSubmit()`。`successMessage` 返回 `null` 可关闭默认成功提示。

## 轮询、上传与下载

- **轮询**：用 Query 的 `refetchInterval`；条件轮询使用函数形式 `refetchInterval: (query) => hasRunning(query.state.data) ? 5000 : false`
- **上传进度**用统一上传会话或业务附件入口。单次表单上传需要进度时，用 `request.postForm(urlOf(op), formData, { onProgress })` 接入对应的 mutation。 [文件与存储](../storage/index.md)
- **二进制读取 / 下载**：后台使用 `request.getBlob` / `request.download`；文件预览使用 `fetchManagedFileBlob`
- **流式 / SSE**：`request.fetchRaw` 拿原生 Response，再经 `utils/streaming.ts` 的 `streamText` / `readSseStream` 读取
- **导出**：列表复用 `ExportButton`，参数取 `page.filterQuery` 或 `useFilterQuery` 的已提交结果；
  当前页/多选传真实 `pageIds` / `selectedIds`，能力以服务端预检为准。`ExportConfigHost` 稳定承载配置侧栏，
  `useExportJobRunner` 提交，同步成功后等待获取文件并触发下载再提示。`cancel` / `retry` 更新目标详情与列表，删除移除对应详情/日志缓存，
  批量删除等待所有请求结束后按成功项清缓存；查询键取 `hooks/queries/export-jobs.ts` 的契约派生 key。
  配置交互、下载授权及模板语义见[导出中心](../backend/export-center.md)。

## 会员端（member SPA）

`src/member/` 是独立入口，使用 `memberQueryClient` 与 `memberRequest`。域 hooks 集中在 `member/hooks/queries.ts`：会员端契约（`memberAuthContract` / `memberSelfContract` / `memberRenewalContract`）经 `apiQueryOptions` / `useApiMutation` 驱动，并统一通过 `requestOptions: { client: memberRequest }` 指定会员请求实例，不得混用后台 `request`。登录 / 注册 / 验证码等需要直接消费响应包络（`code` / `message`）的调用用 `apiRaw(op, input, { client: memberRequest })`。会员端移动列表可使用 `useInfiniteQuery` 实现加载更多。

## 不走 TanStack Query 的场景

以下数据流保持命令式或本地状态：

- WebSocket / SSE / 流式：聊天消息流、进程 SSE、xterm 终端、Docker 日志、AI 流式回复
- 一次性动作：文件下载、验密、网络诊断类单发操作
- 与命令式组件深度耦合的数据流：如 db-admin 的 `useTableRowsInfinite`
- 本地优先且单属主的偏好系统：`hooks/PreferencesProvider.tsx`
- 认证前置流程：登录、重置密码、OAuth / 企业回调、OAuth2 授权页

只要是可缓存的读或会影响其他视图的写，就应进入域 hook。
