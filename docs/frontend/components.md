# 公共组件指南

本页按用途列出 `packages/web/src/components/` 中的公共组件。新页面优先复用这些组件，并按 [UI 规范](/frontend/ui-conventions)、[数据获取与服务端状态](/frontend/data-fetching) 组合。

---

## 列表页基础组件

### ConfigurableTable

`ConfigurableTable` 基于 Semi `Table`，提供列显隐、刷新、表格尺寸、边框、斑马纹、表头背景和全屏展示。标准分页页面可以直接展开 `useListPage()` 返回的 `tableProps`。 [列表页模式](./data-fetching.md#列表页模式)

| 扩展 Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `columnSettings` | `boolean` | `true` | 是否显示列设置入口；同时受用户偏好 `showTableColumnSettings` 控制 |
| `columnSettingsKey` | `string` | 当前路径 + 列 key 自动生成 | 自定义列显隐与显示设置的 localStorage key |
| `columnSettingsLabel` | `string` | `列设置` | 列设置按钮的 `aria-label` 与标题 |
| `onRefresh` | `() => void` | — | 传入后显示刷新按钮 |
| `refreshLoading` | `boolean` | `false` | 刷新按钮 loading / 禁用状态 |

列定义在 Semi `ColumnProps` 之上扩展了 `minWidth`：每个表格**有且只有一个弹性主列**（通常是名称 / 标题列）不写 `width`、改写 `minWidth`，
其余列照常写 `width`。`ConfigurableTable` 按各列宽度之和自动推导 `scroll.x`（页面传入的 `scroll.x` 会被忽略并在开发期告警），
容器更宽时由弹性主列吸收剩余空间，操作列等固定宽度列不会被拉伸；虚拟化表格（`virtualized` + `scroll.y`）同样适用，
组件内部负责表头与行的对齐。

可排序列默认启用 `showSortTip`，受控排序通过表头的 `title` 显示提示。 [表头排序](./data-fetching.md#表头排序)

```tsx
const columns: ColumnProps<User>[] = [
  { title: '用户名', dataIndex: 'username', minWidth: 200 },   // 弹性主列
  { title: '邮箱', dataIndex: 'email', width: 220 },
  createdAtColumn,
  createOperationColumn<User>({ width: 150, actions: … }),
];

<ConfigurableTable
  bordered
  columns={columns}
  {...page.tableProps}
  rowKey="id"
/>
```

`createOperationColumn` 创建的操作列带内部标记，列设置中不可隐藏；移动端宽度固定为 64。
开发期若操作列内容宽超过列内可用宽，控制台会给出一次告警。

### useCrudOperationColumn / createOperationColumn

标准资源的操作列用 `@/components/list-page` 的 `useCrudOperationColumn`：`[...extra, 编辑, ...extraBetween, 删除, ...extraAfter]`，
编辑 / 删除的权限门控（`permission` 前缀派生 `:update` / `:delete`，或 `permissions` / `allow`）、行级 `hidden` / `disabled`、
删除确认（`label` → 「确定要删除「xxx」吗？」或自定义 `title`、`content`）、执行（`remove` 传 `useDelete()` 的 mutation 或回调）与
`successMessage` / `onDeleted` 都按 `deleteAction` 约定接好；列宽缺省 150，每组附加动作 +60。

```tsx
const operationColumn = useCrudOperationColumn<Tag>({
  permission: 'system:tag',
  edit: tagModal,                       // useEditModal 的返回（取 openEdit）或 (record) => …
  remove: deleteMutation,               // 按 [record.id] 调 mutateAsync；或 (record) => …
  label: (r) => r.name,
  extra: (r) => [{ key: 'test', label: '测试', onClick: () => void handleTest(r) }],
  width: 210,
  desktopInlineKeys: ['test', 'edit', 'delete'],
});
```

只有删除或只有编辑、按权限条件拼装的动作数组、`useMemo` 内定义的列继续用下面的 `createOperationColumn`。

`ResponsiveTableActions` 负责表格操作按钮的桌面内联与移动端更多菜单；`createOperationColumn` 是其列形态。

| 字段 | 说明 |
| --- | --- |
| `actions(record)` | 返回动作数组 |
| `width` | 必填。取值 = 最宽内联组合的内容宽 + 40，向上取整到 10（「编辑 / 删除」为 150，单个 2 字动作为 100）；度量常量与常用组合见 skill 的 `ui-patterns.md → 操作列` |
| `title` | 列标题，默认 `操作` |
| `desktopInlineKeys` | 桌面端内联展示的动作 key（不超过 3 个），其余进「更多」菜单；未传时全部内联 |
| `menuAriaLabel` | 更多菜单按钮可访问名称，默认 `更多操作` |
| `emptyContent` | 没有可见动作时的内容，默认 `—`；可传函数按行计算 |

动作字段：`key`、`label`、`onClick`、`danger`、`type`、`loading`、`disabled`、`disabledReason`、`hidden`、`dividerBefore`。
动作随行状态变化时，只把各状态都存在或宽度相近的高频动作放进 `desktopInlineKeys`，状态特有 / 低频动作进「更多」，
避免按最宽状态配宽导致常见行大片留白。

```tsx
const operationColumn = createOperationColumn<User>({
  width: 150,
  desktopInlineKeys: ['edit', 'delete'],
  actions: (record) => [
    { key: 'edit', label: '编辑', onClick: () => modal.openEdit(record) },
    { key: 'delete', label: '删除', danger: true, onClick: () => handleDelete(record.id) },
  ],
});
```

### SearchToolbar

`SearchToolbar` 是列表页顶部搜索区。简单页面可用 `children`；筛选项或操作多时使用结构化 props，以便移动端折叠。

| Prop | 说明 |
| --- | --- |
| `children` | 简单模式内容，自动包裹 `<Space wrap>` |
| `className` | 外层 class |
| `primary` / `filters` / `actions` | 桌面端核心搜索区、筛选区、操作区 |
| `mobilePrimary` / `mobileFilters` / `mobileActions` | 移动端覆盖内容；未传时分别复用桌面端对应内容。更多菜单容器会把按钮平铺为无边框整行，`ExportButton`、`ClearLogsButtons` 等槽位感知组件在菜单内自动切换平铺形态，仅内容不同时才需覆盖 |
| `filterTitle` | 筛选抽屉标题，默认 `筛选条件` |
| `actionTitle` | 更多操作标题，默认 `更多操作` |
| `onFilterApply` / `onFilterReset` | 移动端筛选抽屉底部查询 / 重置回调 |

```tsx
<SearchToolbar
  primary={<><KeywordInput {...bindKeyword('keyword')} /><SearchButton onClick={handleSearch} /><ResetButton onClick={handleReset} /></>}
  filters={<StatusSelect items={statusItems} {...bind('status')} />}
  actions={<CreateButton onClick={modal.openCreate} />}
  mobilePrimary={<><KeywordInput {...bindKeyword('keyword')} /><SearchButton onClick={handleSearch} /><CreateButton onClick={modal.openCreate} /></>}
  onFilterApply={handleSearch}
  onFilterReset={handleReset}
/>
```

### toolbar-controls

`@/components/toolbar-controls` 提供标准按钮：

| 组件 | 视觉 | 默认文案 |
| --- | --- | --- |
| `SearchButton` | `type="primary"` + `Search` 图标 | 查询 |
| `ResetButton` | `type="tertiary"` + `RotateCcw` 图标 | 重置 |
| `RefreshButton` | `type="tertiary"` + `RotateCcw` 图标 | 刷新 |
| `CreateButton` | `type="primary"` + `Plus` 图标；`permission` 传权限码时无权限不渲染 | 新增 |
| `BatchDeleteButton` | `type="danger"` + `theme="light"` + `Trash2` 图标，文案带选中数 | 批量删除 (N) |
| `BatchEnableButton` / `BatchDisableButton` | `theme="light"` + `CircleCheck` / `Ban` 图标，文案带选中数；停用侧 `warning`，传 `danger` 变红 | 批量启用 (N) / 批量停用 (N) |
| `BatchStatusButtons` | 上面两个按钮的成对形态，`onChange(status)` 通常接 `components/list-page` 的 `batchStatusHandler(...)` | — |

前四者 props 一致：`onClick`、`disabled`、`loading`、`children`。文案不同时用 `children` 覆盖；批量按钮的是否渲染仍由调用方按「有选中 && 有权限」判断。

### search-filters

`@/components/search-filters` 收敛列表页筛选控件的装饰性属性。

| 组件 | 关键 props | 默认行为 |
| --- | --- | --- |
| `KeywordInput` | `value`、`onChange(value)`、`onSearch`、`width` | 放大镜前缀、`showClear`、宽度 220、回车触发 `onSearch` |
| `FilterSelect` | `placeholder`（「全部 X」）、`items` 或 `groups`、`value`、`onChange(value)`、`width` | 单选枚举筛选：`showClear`、宽度 120、清空回调 `undefined`；其余 Select props 穿透 |
| `StatusSelect` | `items`、`value`、`onChange(value)`、`width` | `FilterSelect` 的状态特化，占位固定 `全部状态` |
| `DateRangeFilter` | `value`、`onChange(range)`、`type`、`width` | 默认 `dateTimeRange`、宽度 400（`DATE_TIME_RANGE_FILTER_WIDTH`）；`type="dateRange"` 时宽度 280（`DATE_RANGE_FILTER_WIDTH`）。默认宽度是不截断内容的下限，`width` 只用于 `100%` 之类自适应场景 |

标准列表页的工具栏用 `@/components/list-page` 的 `ListSearchToolbar`（关键字 / 筛选 / 查询 / 重置 / 新增 / 低频操作按桌面与移动端排布）：
契约写法 `<ListSearchToolbar page={page} filters={['keyword', 'status', ['startTime', 'endTime']]} overrides={…} extraFilters={…} />`
由契约 query 的 `x-filter` 语义派生控件（`components/list-page/ContractFilters.tsx`），槽位写法（`keyword` / `filters` + `onSearch` / `onReset`）留给映射模式页面；
边输边筛、没有「查询」按钮语义的即时过滤页用同目录的 `InstantFilterToolbar`（`primary` / `filters` / `onRefresh` / `onReset` / `actions` / `extra`）。
控件的 `value` / `onChange` 由 `@/hooks/useListPage`（标准分页列表：搜索状态 → `toQuery` 筛选映射 → 域 `useList` → 表格 `tableProps` 一次接好）
或 `@/hooks/useListSearch` 的 `bind` / `bindKeyword` 展开，见 [数据获取与缓存 → 列表页模式](./data-fetching.md#列表页模式)。

---

## 表单与展示组件

| 组件 | 用途 |
| --- | --- |
| `AppModal` | 带全屏/还原按钮的 Semi `Modal` 封装，默认 `closeOnEsc`；扩展 props 为 `fullscreenable`、`fullscreen`、`onToggleFullscreen` |
| `EditFormModal` / `EditFormSheet` | 新增 / 编辑表单壳：接 `useEditModal` 的返回值，渲染 `AppModal({...modalProps}) > Spin(detailLoading) > Form(key=formKey, formProps)`（抽屉形态为 `SideSheet` + `ModalFooter(footerProps)`）；`title` / `okText` / `width` 直接作属性覆盖，Form 之前的说明传 `header`，Form 额外属性传 `formProps` |
| `ImageUploadField` | 单图上传字段，封装上传、缩略图预览与删除 |
| `FormTimezoneSelect` | 表单内时区选择字段，默认必填；可传 `field`、`label`、`required` |
| `SliderInput` / `FormSliderInput` | 滑块 + 精确输入联动；适合有明确上下界的数值配置 |
| `ColorPickerInput` | Semi `ColorPicker` 表单封装，值为颜色字符串 |
| `PasswordStrengthMeter` | 密码强度与策略达标提示 |
| `DictTag` | 按 `dictCode` + `value` 渲染字典 Tag；支持 `fallback`、`size` 与其他 Tag props |
| `DictSelect` | 按字典编码加载字典项，支持单选/多选 |
| `DepartmentSelect` | 启用部门树选择，支持单选/多选 |
| `UserSelect` | 用户下拉选择，支持单选/多选 |
| `UserTransferSelect` | 用户穿梭选择器，支持按部门组织展示 |
| `MemberSelect` | 会员远程搜索下拉 |
| `RegionSelect` | 省市区 Cascader；props 包含 `value`、`onChange`、`placeholder`、`disabled`、`showClear`、`changeOnSelect`、`style`、`className` |
| `SignaturePad` | 底层 Canvas 手写画布，输出 PNG data URL；业务接入使用 SignatureField |
| `SignatureField` | 统一手写、个人签名复用与快照只读展示，输入/策略见[签名字段](../workflow/form-design.md#签名字段) |
| `JsonBlock` | JSON 内容块展示 |
| `UserAvatar` | 用户头像展示，缺省头像按名称生成稳定色块 |
| `UserDisplay` | 用户展示组件，组合头像、昵称/用户名等信息 |
| `UserPreviewCell` | 表格用户/成员列，头像组 + 数量；传 `scope` 后可打开成员名单 |

```tsx
<DictTag dictCode="common_status" value={record.status} />

<RegionSelect value={regionCodes} onChange={setRegionCodes} changeOnSelect={false} />
```

`EditFormModal` 与 `EditFormSheet` 处理表单重挂载与详情加载。通过 `formProps` 扩展表单属性，业务页面只声明字段。如果入口使用独立请求客户端，签名字段通过 `SignatureClientProvider` 接入当前客户端，移动审批采用此方式。 [移动审批](../workflow/mobile-approval.md)

---

## 布局、导航与状态组件

| 组件 | 用途 |
| --- | --- |
| `MasterDetailLayout` | 主从分栏布局；支持左右切换、拖拽宽度、折叠、`persistKey` 持久化、容器宽度响应式、`onBack` / `onMasterBack` 返回条 |
| `MasterDetailLayout.Header` / `Body` / `SideToggle` | 分栏内部标题、内容区与左右切换按钮 |
| `NavListPanel` | 左侧平铺列表面板；props 包含 `title`、`headerExtra`、`search`、`loading`、`emptyText`、`footer`、`dataSource`、`renderItem`、`bodyNoPadding`、`rawBody` |
| `NavListItem` | 平铺列表项；支持 `active`、`primary`、`secondary`、`meta`、`icon`、`extra`、`extraAlwaysVisible` |
| `NavListItemActions` | 列表项 / 面板头部的「更多」菜单（`items: { key, label, icon?, danger?, hidden?, disabled?, onClick }[]`），触发按钮阻止冒泡，全部隐藏时不渲染 |
| `BreadcrumbMenuPopover` | 面包屑菜单 Popover，支持目录层级跳转 |
| `MenuSearchInput` | 顶栏菜单搜索触发器 |
| `MenuCommandPalette` | 统一搜索面板，按需加载，支持查找菜单与已接入的业务对象 |
| `NProgress` | 顶部路由切换进度条 |
| `PageLoading` | 页面级或内联加载态 |
| `PageErrorBoundary` / `RouteErrorBoundary` | 页面错误边界，动态 chunk 加载失败时提供整页刷新 |
| `FullPageRetry` | 全屏失败重试页，支持离线说明、重试中状态与次要操作 |
| `MaintenanceOverlay` | 维护提示、预计时间和恢复检查；后台可附加管理员登录 / 恢复管理入口 |
| `MaintenanceBoundary` | 会员与移动审批的维护状态门禁，保留凭证并在恢复后校准查询缓存，见[维护模式](../backend/maintenance-mode.md) |
| `LockScreen` | 后台锁屏界面 |
| `ForceChangePasswordModal` | 强制修改密码弹窗 |
| `TaskTray` | 顶栏全局异步任务托盘 |
| `FeedbackWidget` | 意见反馈弹层 |
| `QuickChatButton` | 快捷聊天悬浮入口 |
| `ElectronTitleBar` | Electron 自定义标题栏 |
| `Watermark` | 页面水印覆盖层 |
| `ThemedReactFlow` | 跟随应用主题的 React Flow 画布封装 |

---

## 数据可视化与报表组件

| 组件 | 用途 |
| --- | --- |
| `charts/StatCard` | 指标卡，展示标题、数值、趋势、图标等 |
| `charts/StatGrid` | 指标卡响应式网格 |
| `charts/ChartCard` | 看板图表卡片：标题栏 + `extra`、`loading` 骨架、`empty` 空态占位，页面只写图表 |
| `charts/EmptyChart` | 图表空态 |
| `charts/builders.ts` | VChart spec 构建工具 |
| `charts/palette.ts` | 图表统一色板 |
| `data-viz/MetricMeter` | 有界度量条；props 包含 `value`、`label`、`min`、`max`、`valueText`、`tone`、`height` |
| `data-viz/DataBar` | 相对数据条；props 包含 `value`、`max`、`minPercent`、`color` |
| `ReportEmbed` | 报表看板嵌入组件，支持受控筛选值 |
| `ReportParamDialog` | 报表参数填写对话框 |

---

## 文件与预览组件

| 组件 | 用途 |
| --- | --- |
| `FileAttachment` | 附件上传、展示和预览，可绑定文件归属上下文。默认上传操作来自文件契约 |
| `FileNameCell` | 表格文件名单元格：类型图标、省略、Tooltip |
| `FilePreviewModal` | 统一文件预览弹窗，详见[文件预览组件](/frontend/file-preview) |
| `FilePreviewLayer` + `useFilePreview` | 图集预览、非图片预览、不可预览文件新窗口打开与鉴权下载的组合方案 |
| `PDFPreviewPanel` | PDF 预览面板（`@embedpdf/react-pdf-viewer`） |
| `FileViewerPreviewPanel` | Office、OFD、压缩包、邮件、XMind、图形、数据资产、地理数据预览面板 |
| `JsonPreviewPanel` | JSON 只读预览 |
| `MarkdownPreviewPanel` | Markdown 只读预览 |
| `MonacoPreviewPanel` | 代码和纯文本只读预览 |

---

## 业务弹层与媒体组件

| 组件 | 用途 |
| --- | --- |
| `AnnouncementDetailModal` | 公告详情弹窗，支持上一条/下一条 |
| `ApprovalTimeline` | 审批流时间线 |
| `AsyncTaskProgress` | 异步任务进度展示；确定进度用进度条，不定进度用 Spin |
| `AvatarCropperModal` | 头像裁剪弹窗 |
| `PresetAvatarPickerModal` | 预设头像选择弹窗 |
| `CronBuilderModal` | 6 字段 Cron 可视化编辑弹窗 |
| `CronBuilderPopover` | Cron 快速选择 Popover |
| `ImportButton` | 通过统一导入弹窗上传文件、检查表头、映射、预检和提交任务。 [导入中心](../backend/import-center.md) |
| `ExportButton` / `ExportConfigHost` | 从页面提交的筛选打开导出配置，由布局持续承载侧栏。 [导出中心](../backend/export-center.md) |
| `IconPicker` | lucide 图标选择器 |
| `MediaPickerModal` | 媒体库选择器，支持搜索与就地上传 |
| `MonthCalendar` | 月视图日历；月份切换统一用月份选择器（`DatePicker type="month"`，无上一月/下一月箭头），一行内可选放说明文案 `hint`；`weekStartsOn` 默认跟随「一周起始日」偏好；全站日历（会员签到记录/会员签到页/内容日历）都走这个组件 |
| `CursorContextDropdown` | 光标上下文菜单 |

---

## 权限、日志与工作流组件

| 组件 | 用途 |
| --- | --- |
| `permissions/MenuPermissionPanel` | 页面访问树面板；`pagesOnly` 用于只选择导航页面 |
| `permissions/CapabilityPanel` | 接口权限面板：页面读 / 操作权限 / API-only 权限码；`onlySelected` 用于只读有效权限 |
| `permissions/EffectivePermissionsPanel` | 最终有效权限双栏预览：页面权限树 + 接口权限列表，独立滚动与来源摘要 |
| `permissions/DataScopePanel` | 数据权限范围面板 |
| `logs/LoginLogsTable` | 登录日志表格 |
| `logs/OperationLogsTable` | 操作日志表格 |
| `logs/ClearLogsControl` | 日志清理入口 |
| `logs/ModuleOperationPie` | 模块操作分布饼图 |
| `workflow/SavedViewsBar` | 列表筛选条件保存视图条 |
| `workflow/BusinessFormHost` | 工作流业务表单宿主，通过独立业务表单注册表解析组件。 [页面注册表](./routing.md#菜单-component-字段与页面注册表) |
| `workflow/WorkflowApprovalChainPanel` | 发起态审批链路预览面板 |
| `workflow/WorkflowApprovalDetailSheet` | 审批详情抽屉 |
| `workflow/WorkflowGraphView` | 流程图只读预览 |
| `workflow/WorkflowInstanceCell` | 流程实例列展示 |
| `workflow/WorkflowInstanceDetailPanel` | 流程实例详情面板 |
| `workflow/WorkflowInstanceDetailSheet` | 流程实例详情抽屉 |
| `workflow/WorkflowLaunchForm` | 流程发起表单 |
| `workflow/WorkflowNodeListView` | 流程节点线性列表 |
| `workflow/WorkflowPriorityTag` | 流程优先级 Tag |
| `workflow/WorkflowProcessLayout` | 流程处理页布局 |
| `workflow/WorkflowSideSheet` | 工作流侧边抽屉 |
| `workflow/BusinessWorkflowPanel` | 业务表单与流程信息的组合面板，接收业务内容、预览、运行上下文和审批轮次，复用普通流程两栏布局；接法见[业务模块接入工作流](../workflow/business-integration.md) |
| `workflow/WorkflowApprovalChain` | `WorkflowApprovalChainPanel` 导出的审批链纯展示组件，业务预览使用同一呈现，不负责请求 |
| `workflow/WorkflowSLATag` | SLA / 超时展示 Tag |
| `workflow/WorkflowSummaryLine` | 流程摘要行 |
| `workflow/workflow-task-columns.tsx` | 任务表格列工厂：任务编号、节点、类型、状态、处理人、意见、耗时等 |
| `workflow/workflow-runtime.ts` | 工作流运行态标签、节点状态与审批人辅助函数 |

---

## 组件子目录库

- **`entity-relations/`** 提供关联面板、对象时间线、实体徽标与关注入口。 [关联视图](../guide/entity-relations.md) [对象关注](../guide/entity-watches.md)
- **`charts/`**：指标卡、空图表、VChart spec 构建工具和统一调色板。页面只需要指标卡时直接从 `@/components/charts/StatCard` 导入，避免桶文件带入 VChart 依赖。
- **`data-grid/`**：db-admin 数据浏览用虚拟滚动可编辑表格，包含单元格编辑、选择、剪贴板、列宽、本地排序与 xlsx 导出工具。`showSortTip` 默认开启，排序按钮提示打开菜单，支持点击表头发起服务端排序时，表头同时提示下一步动作。
- **`data-viz/`**：轻量条形可视化组件 `MetricMeter` 与 `DataBar`。
- **`logs/`**：日志列表、清理和统计图组件。
- **`permissions/`**：菜单权限与数据权限面板。
- **`workflow/`**：工作流运行态、详情、审批链路、任务列与流程布局组件。
