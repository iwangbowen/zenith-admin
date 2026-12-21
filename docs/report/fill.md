# 数据填报

数据填报解决「报表平台缺一段人工录入的数据」问题：管理员设计填报模板（复用工作流表单设计器）→ 填报人通过填报入口提交 → 人工审核或 Workflow 流程审批 → **批准后自动生成数据集**，直接供仪表盘/打印报表消费。

涉及三个入口：

| 入口 | 路径 | 用途 |
|------|------|------|
| 填报模板 | `/report/fill-templates` | 管理员设计、发布、下线模板 |
| 填报入口 | `/report/fill/{code}` | 填报人按模板编码填写提交（从模板列表「去填报」进入） |
| 填报记录 | `/report/fill-records` | 「我的填报」与「审核管理」两个标签页 |

## 填报模板

模板直接复用工作流的 **表单 Schema（WorkflowFormSchema）**，新建/编辑为两步向导：

1. **基本信息**：模板编码（唯一，发布后作为填报入口地址）、名称、负责人、资源目录、**是否需要审核**、审核流程（可选绑定 Workflow 流程定义）、模板说明。
2. **字段设计**：可视化设计表单字段，右侧标签页可随时**预览**填写效果。

### 模板生命周期

状态为 **`draft（草稿）→ published（已发布）→ disabled（已下线）`**：

- 「**发布**」时固化 schema 与修订号；**已有记录继续使用自己的 schema 快照**，不受后续模板编辑影响；
- 「**下线**」后不再接受新填报；「**克隆**」可复制模板快速建新版；
- 列表提供「**去填报**」直达填报入口。

## 填报与审批

### 记录状态机

```mermaid
stateDiagram-v2
    direction LR
    [*] --> draft: 保存草稿
    draft --> submitted: 提交人工审核
    draft --> in_review: 提交流程审批
    draft --> approved: 免审通过
    submitted --> approved: 人工通过
    submitted --> rejected: 人工驳回
    in_review --> approved: 流程通过
    in_review --> rejected: 流程驳回
    rejected --> submitted: 修改后重提人工审核
    rejected --> in_review: 修改后发起新审批轮次
    draft --> cancelled: 取消草稿
    rejected --> cancelled: 取消填报
    submitted --> cancelled: 取消待审填报
    in_review --> cancelled: 流程撤回或取消
```

- 填报人在「我的填报」点「**发起填报**」选择已发布模板进入填报入口；草稿与被驳回的记录点「**编辑 / 修改重提**」会带着记录 ID 回到填报入口继续填写；
- 「取消草稿 / 撤回」把记录置为已取消；提交携带 `expectedRevision`，防止重复提交与并发覆盖，状态冲突时会提示刷新；
- 记录「详情」可查看**冻结表单快照**（当时的表单结构 + 填写值）与审核轨迹。

### 审核方式

| 模板配置 | 审核方式 |
|----------|----------|
| `needReview = false` | 提交即批准 |
| `needReview = true`，未绑定流程 | 由拥有 `report:fill:record:review` 的审核人在「审核管理」人工**通过 / 驳回** |
| `needReview = true`，绑定 `workflowDefinitionId` | 提交发起 **Workflow 流程实例**，审核操作按流程节点进行 |

流程实例、填报状态和本轮关联在同一事务中保存。发起时即完成审批的记录直接返回终态。流程退回修改时保留当前轮次，终态驳回后的填报重提发起新轮次。

工作流通过业务适配器在本轮实例的事务内回写通过、驳回、撤回或取消结果。免审、人工通过和流程通过均在批准事务内持久化消费同步任务。 [业务模块接入工作流](../workflow/business-integration.md)

## 批准后生成数据集

每次批准记录时递增模板的数据版本，为该记录写入 `approvedDataVersion`，并保存任务中心的 `report-fill-sync` 任务和 `syncTaskId`。任务中心在提交后投递，负责补投与重试。

Worker 从一致性快照读取该模板截至快照版本的全部批准记录。在持有任务执行权且快照版本晚于已发布版本时，整体替换生成数据集，同时写入 `publishedDataVersion` 和本次覆盖记录的同步结果。模板和已同步记录通过 `generatedDatasetId` 引用同一静态数据集，供仪表盘、打印报表与预警使用。

> 金额类字段按表单定义处理，业务金额建议使用**整数分**。

## 导出

填报记录支持导出（接入导出中心），需要 `report:fill:record:export`。

## 权限

| 操作 | 权限码 |
|------|--------|
| 模板查看 | `report:fill:template:list` |
| 模板新增 / 编辑 / 删除 | `report:fill:template:create` / `:update` / `:delete` |
| 模板发布 / 下线 | `report:fill:template:publish` |
| 模板克隆 | `report:fill:template:clone` |
| 我的填报查看 | `report:fill:record:list` |
| 新建 / 编辑草稿 | `report:fill:record:create` / `:update` |
| 提交 | `report:fill:record:submit` |
| 撤回 / 取消 | `report:fill:record:cancel` |
| 审核（审核管理标签页） | `report:fill:record:review` |
| 导出 | `report:fill:record:export` |
