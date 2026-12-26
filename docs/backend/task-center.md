# 任务中心（通用异步任务框架）

任务中心为长耗时、可重试、需要进度或需要取消/断点恢复的业务操作提供统一异步执行框架。业务页面提交任务，后端持久化任务实例并投递 pg-boss 队列，Worker 执行注册的 handler，进度通过任务表与 WebSocket 同步到前端。

与「系统调度」的分工：

| | 系统调度（调度中心） | 任务中心 |
| --- | --- | --- |
| 管理对象 | cron / 队列 Worker / 系统周期任务 | 用户提交的业务任务实例 |
| 数据粒度 | 每个执行器与每次运行日志 | 每次任务的状态、进度、断点、结果、行级明细 |
| 主要使用者 | 管理员 / 运维 | 业务用户查看自己的任务，管理员监控全局任务 |

任务中心使用 `async-tasks.interactive`、`async-tasks.batch` 和 `async-tasks.maintenance` 三条共享队列。队列启用独立 `partition`、`notify: true`（Worker 监听 LISTEN/NOTIFY），完成态保留 1 天。本地并发默认分别为 4、2、1，可通过 `ASYNC_TASK_CONCURRENCY_*` 调整；跨节点租户组并发默认同为 4、2、1，可通过 `ASYNC_TASK_GROUP_CONCURRENCY_*` 调低，按 `group.id = tenant:<tenantId>` 限制单租户在全部节点上的并发，避免占满整条车道。作业级 `expireInSeconds` 按 handler 执行超时加 60 秒余量推导（上限 14 天），租户任务不附组时不设组并发。任务实例在「系统设置 → 任务中心」查看。

## 架构

```text
业务页面提交（api 进程）
   │  业务接口调用 submitAsyncTask()
   ▼
async_tasks（pending，快照 maxAttempts / retryDelayMs / tenant / createdBy / nodeId / queueLane）
   │
   │  pg-boss 车道队列 async-tasks.<lane>（affinity: 'any'，按 handler.lane 分车道投递）
   │  或 async-tasks/node/<hostname_pid>（affinity: 'node'，只有提交它的进程领取，不分车道）
   ▼
共享消费者或节点亲和消费者 → runAsyncTask(taskId, dispatchToken) → handler.run(ctx)
   │                                     │
   │                                     ├─ ctx.progress(): 进度 / 断点 / 心跳 / WS 推送
   │                                     ├─ ctx.reportItems(): async_task_items 行级明细 upsert
   │                                     └─ 抛错: 自动重试或 failed
   ├─ WebSocket task:changed（经 Redis 扇出，提示创建者会话重新查询进度）
   └─ system_scheduler_runs（系统调度运行日志）

async-tasks-drain（每分钟，Worker 执行）:
  - 回收心跳超时的 running 任务并重投
  - 重投长时间停留 pending 且已到执行时间的任务
  - 节点亲和任务的目标进程已无心跳时标记 failed，提示重新提交
  - 单条重投失败只记日志，不影响本轮其余任务

data-retention（每天 03:00）:
  - 按数据保留策略清理已结束任务；类型级 retentionDays 可覆盖
```

核心文件：

- `packages/server/src/lib/task-center/`：框架入口、类型、注册表、运行器、策略与实体映射。
- `packages/server/src/routes/tasks/async-tasks.ts`：任务中心管理 API。
- `packages/server/src/services/tasks/async-tasks.service.ts`：列表、统计、权限、操作服务。
- `packages/server/src/bootstrap/workers.ts` 装配任务类型，`bootstrap/scheduler-queues.ts` 声明共享队列。迁移准备共享队列，Worker 绑定消费者。节点亲和队列由目标进程创建并消费。
- `packages/server/src/bootstrap/system-tasks.ts`：`async-tasks-drain` 兜底扫描注册。
- 前端：`useAsyncTasks` / `TaskTray` / `/system/task-center` / `/biz/task-demo`。

数据表：

| 表 | 说明 |
| --- | --- |
| `async_tasks` | 任务实例、状态、进度、断点、结果、错误、重试策略快照、内部业务去重键 `dedupe_key`、租户、创建者；`node_id` 记录节点亲和任务的目标进程（`hostname:pid`），普通任务为 `null` |
| `async_task_items` | 可选的行级处理明细，按 `task_id + item_key` 幂等覆盖 |
| `async_task_type_configs` | 任务类型运行时策略，覆盖注册默认值 |

## 业务接入三步

### ① 注册任务类型（启动时执行一次）

```ts
import { registerTaskHandler } from '../../lib/task-center';

registerTaskHandler({
  taskType: 'item-batch-check',
  title: '批量检查',
  module: '业务示例',
  allowConcurrent: false,
  maxAttempts: 3,
  retryDelayMs: 5000,
  retentionDays: 90,
  affinity: 'any', // 默认任意 worker；本机文件系统任务用 'node'
  async run(ctx) {
    let processed = Number(ctx.checkpoint?.processed ?? 0);
    const rows = await loadRows(ctx.tenantId, ctx.payload);

    for (let i = processed; i < rows.length; i++) {
      const ok = await checkOne(rows[i]);
      processed = i + 1;
      await ctx.reportItems([{ key: `row-${i + 1}`, label: rows[i].name, status: ok ? 'success' : 'failed' }]);
      const { cancelRequested } = await ctx.progress({
        processed,
        total: rows.length,
        note: `已检查 ${processed}/${rows.length} 条`,
        checkpoint: { processed },
      });
      if (cancelRequested) return { processed };
    }

    return { processed };
  },
});
```

将业务注册函数接入 `bootstrap/workers.ts` 的 `declareTaskHandlers()`。启动时先装配并冻结任务目录，再开始接收任务或绑定消费者。运行时策略以代码默认值为基础，管理员在任务类型页保存的调整落在 `async_task_type_configs`。完整示例见 `services/tasks/task-demo-handlers.ts`。

`affinity` 默认为 `any`。需要处理提交节点本地资源时声明 `node`，使用提交进程专属队列。目标节点离线后任务失败并提示重新提交。执行器从持久化记录获取租户、创建者和业务关联信息。业务写入使用受当前执行轮次保护的 `ctx.transaction()`。

### ② 业务接口中提交任务

```ts
import { submitAsyncTask, mapAsyncTask } from '../../lib/task-center';
import { okBody } from '../../lib/openapi-schemas';

const row = await submitAsyncTask({
  taskType: 'item-batch-check',
  payload: { batchId },
  dedupeKey: `item-batch-check-${batchId}`,
});

return c.json(okBody(mapAsyncTask(row), '任务已提交'), 200);
```

`submitAsyncTask()` 依赖 `currentUser()`，通常在已认证 HTTP 请求中调用。提交时会检查：

- 任务类型必须已注册；
- `enabled=false` 时拒绝新提交；
- `allowConcurrent=false` 时，同一创建者未结束的同类型任务会阻止重复提交；
- HTTP 请求幂等由 Command Kernel 承担；`async_tasks` 不保存触发命令外键，异步任务依靠自身业务幂等键、`dedupe_key` 与任务中心状态约束；
- `dedupeKey` 用于内部事件消费者 / 定时任务等业务去重，按「租户 + 创建者 + 任务类型 + key」命中已有任务，避免跨租户或跨用户泄漏；不得把客户端请求幂等键写入任务表；
- 策略读取失败会中止并回滚提交，只有策略表确实没有覆盖行时才使用注册默认值；
- `maxAttempts` 与 `retryDelayMs` 写入任务快照，后续策略调整不会改变已提交任务的重试计划。

### 与业务事务一起提交

任务需要与业务写操作原子提交时，使用 `persistAsyncTask(tx, input)`。策略读取和任务写入共用该事务，事务提交后再入队。独立提交使用 `submitAsyncTask(input)` 自动管理事务。

```ts
import { persistAsyncTask, enqueueAsyncTask } from '../../lib/task-center';

const task = await db.transaction(async (tx) => {
  await tx.insert(orders).values(orderData);
  return persistAsyncTask(tx, { taskType: 'order-sync', payload });
});

await enqueueAsyncTask(task.id);
```

`persistAsyncTask()` 只接受事务执行器且不会入队，调用方必须在事务成功返回后投递。提交成功但入队失败时，每分钟兜底扫描会重投长期停留 `pending` 的任务。

业务还需原子持有文件等关联资源时，使用 `persistAsyncTaskWithResult(tx, input)` 获取 `{ row, created }`；只在 `created=true` 时增加引用，相同幂等规格重放不能重复持有资源。关联写入与任务记录使用同一事务，入队仍放在提交后。

### ③ 前端展示进度

```tsx
import { useMyAsyncTasks } from '@/hooks/useAsyncTasks';
import AsyncTaskProgress from '@/components/AsyncTaskProgress';

const { tasks, loading, refresh } = useMyAsyncTasks({ taskTypes: ['item-batch-check'] });
```

`useMyAsyncTasks` 收到 WebSocket `task:changed` 后按当前会话权限重新查询，并在存在进行中任务时使用轮询兜底。进度单元格使用 `<AsyncTaskProgress task={task} />`：`totalCount` 有值显示百分比，无总量显示不定进度。

## TaskRunContext API

| 成员 | 说明 |
| --- | --- |
| `taskId` | 任务 ID |
| `tenantId` | 持久化任务记录的可信租户 |
| `dispatchToken` | 当前派发轮次标识 |
| `payload` | 提交时传入的任务参数 |
| `checkpoint` | 上次持久化的断点；首次执行为 `null` |
| `attempt` | 第几次领取执行；首次为 1，自动重试 / 断点恢复 / 兜底重跑递增，重新开始清零 |
| `progress(update)` | 上报 `processed` / `failed` / `total` / `note` / `checkpoint`，刷新心跳并推送 WS；返回 `{ cancelRequested }` |
| `reportItems(items)` | 批量上报行级明细，按 `taskId + key` 幂等 upsert |
| `isCancelRequested()` | 单独查询取消标记；通常使用 `progress()` 返回值即可 |
| `transaction(fn)` | 在任务执行权与租约校验下提交一段短业务事务 |

handler 应在每批调用 `progress()` 保存业务进度与断点。运行器定期续心跳，兜底扫描回收超过 90 秒无心跳的 `running` 任务。每次执行还有独立的 `executionTimeoutMs`，默认 10 分钟。重跑时按 checkpoint 和业务幂等键恢复。 [业务事务执行权](#业务事务执行权与状态结算)

主动终止用 `TaskCancelledError(message, result?)`，结果为 `cancelled`。不可重试的业务失败使用 `TaskNonRetryableError`，直接进入 `failed`。

## 自动重试

handler 抛错时，若 `attempts < maxAttempts` 且未请求取消，框架会自动重试：

- 状态回到 `pending`；
- `nextRunAt` 设为 `retryDelayMs × 2^(attempts-1)`，上限 15 分钟；
- `checkpoint` 保留；
- pg-boss 使用 `sendAfter` 定时投递；
- 领取时校验 `nextRunAt`，兜底扫描不会提前重投退避中的任务；
- 重试耗尽后状态为 `failed`。

断点恢复沿用原任务的 `maxAttempts` 与 `retryDelayMs` 快照；重新开始会从当前类型策略刷新这两个字段。

## 生命周期与操作

```text
pending ──领取──► running ──完成──► success ─┐
   │取消              │抛错                  ├─► 重新开始（清空进度 / 断点 / 明细）
   ▼                  ▼                      │
cancelled          pending / failed ─────────┘
                      │
                      └─ 断点恢复（保留 checkpoint）
```

| 操作 | 语义 | 适用状态 |
| --- | --- | --- |
| 取消 | `pending` 直接终止；`running` 置 `cancelRequested`，由 handler 协作退出 | `pending` / `running` |
| 断点恢复 | 保留进度与 checkpoint，重新入队继续执行 | `failed` / `cancelled` |
| 重新开始 | 清空进度、断点、结果和明细，按类型策略重新快照 `maxAttempts` 与 `retryDelayMs` | `success` / `failed` / `cancelled` |
| 删除 | 删除已结束任务记录 | `success` / `failed` / `cancelled` |
| 清理 | 删除超过保留期的已结束任务；全局策略由数据保留中心驱动，类型可设置 `retentionDays` | — |

## API 一览

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/async-tasks/types` | 登录 | 已注册任务类型与生效策略 |
| `PUT` | `/api/async-tasks/types/{taskType}/config` | `system:async-task:config` | 更新类型运行时策略 |
| `GET` | `/api/async-tasks/stats` | `system:async-task:list` | 统计概览 |
| `GET` | `/api/async-tasks/mine` | 登录 | 我的任务列表 |
| `GET` | `/api/async-tasks` | `system:async-task:list` | 当前访问范围内的任务，支持类型、状态、标题、内容、提交人、时间范围筛选 |
| `GET` | `/api/async-tasks/{id}` | 创建者或 `system:async-task:list` | 任务详情 |
| `GET` | `/api/async-tasks/{id}/items` | 创建者或 `system:async-task:list` | 任务项明细分页 |
| `POST` | `/api/async-tasks/{id}/cancel` | 创建者或 `system:async-task:manage` | 取消任务 |
| `POST` | `/api/async-tasks/{id}/resume` | 创建者或 `system:async-task:manage` | 断点恢复 |
| `POST` | `/api/async-tasks/{id}/restart` | 创建者或 `system:async-task:manage` | 重新开始 |
| `POST` | `/api/async-tasks/batch-cancel` | `system:async-task:manage` | 批量取消 |
| `POST` | `/api/async-tasks/batch-delete` | `system:async-task:manage` | 批量删除已结束任务 |
| `DELETE` | `/api/async-tasks/{id}` | `system:async-task:manage` | 删除任务记录 |
| `POST` | `/api/async-tasks/cleanup` | `system:async-task:cleanup` | 立即清理过期任务记录 |

`/api/async-tasks/stats` 一次并行返回多维统计：状态计数、近 24 小时耗时分位、今日概览、近 14 天/24 小时趋势、提交人 Top 5、按任务类型聚合、按模块聚合（模块取自类型注册表，任务表不存模块）、近 7 天已结束任务的耗时分布（固定 6 档），以及近 28 天「星期 × 小时」提交分布（按业务时区，ISO 星期序号）。任务统计页签据此展示健康度指标卡与 8 张图表。

多租户模式下，任务管理员在当前租户范围内使用查询和管理权限，创建者在相应租户范围内处理本人任务。平台超管全局视角可跨租户查询和管理，手工清理和调整类型策略也只在该视角开放。CMS 发布任务进一步执行发布中心的操作权限与站点访问规则。

`task:changed` 推送给任务创建者，载荷仅含 `{ stateChanged: boolean }`，任务信息由当前会话重新查询。

## 全局任务托盘

顶栏「我的任务」入口（`TaskTray`）展示当前用户进行中任务和近期完成任务。Badge 显示进行中数量，Popover 内展示进度并支持取消。数据源与业务页共享 `useMyAsyncTasks`。

## 与导出中心的分工

导出中心负责规格准备、字段与格式、脱敏、分卷、授权证明、受控下载和文件留存；
异步导出以 `data-export` 类型复用本任务中心。`export_jobs` 与关联 `async_tasks` 同事务创建，
领取、租约、心跳、自动重试和取消由任务中心负责，当前轮次的文件引用及导出终态由事务结算挂接。
业务导出不另建队列；同步/异步由实体策略与平台预算决定。规格、模板与定时调度见[导出中心](./export-center.md)。

## 业务示例

CSV / XLSX 文件导入通过[导入中心](./import-center.md)声明 `ImportDefinition`，统一复用 `data-import-preview` 和 `data-import`。文件检查、字段映射、预检确认、重复策略和错误回导由导入中心负责；领取、进度、取消、恢复与保留期清理由任务中心负责，不另建文件导入 handler 或队列。

业务示例页 `/biz/task-demo` 注册两个演示类型：

- `demo-batch`：批量处理演示，可并发，`maxAttempts=3`，包含硬失败点、软失败间隔和行级明细。
- `demo-serial`：串行阶段演示，不可并发，用于演示重复提交拦截和不定进度。

Demo 模式通过 MSW 模拟提交、进度、取消、断点恢复、重新开始、自动重试和类型策略调整。


## 业务事务执行权与状态结算

处理器执行时 `ctx.transaction(fn)`（领域方法也可调用 `taskTransaction(fn)`）在同一数据库事务内锁任务行，写业务前后检查 running 状态、派发 token、取消标记、数据库时钟下的心跳租约和本次执行截止时间。锁顺序统一为任务、关联流程聚合、领域聚合；不能用 handler 返回后的 token 检查替代业务提交保护。事务只做有界本地写入，外呼在事务外进行。心跳和进度更新不能续活已过期的租约。

任务类型可声明 `settleInTransaction(tx, task)`，任务领取、自动重试、失败、取消、恢复和回收的状态与领域续接在同一事务提交；续接失败时二者同时回滚。成功业务写入仍需自己的唯一键和幂等判定，任务取消不撤销已经提交的业务事实。

关联资源的持有、释放和重置必须使用任务生命周期钩子，钩子仅执行有界数据库操作，失败时与对应状态或删除操作一起回滚：

| 钩子 | 调用边界 | 实现要求 |
| --- | --- | --- |
| `settleInTransaction(tx, task)` | 任务状态转换 | 按当前状态与执行轮次结算关联记录；文件产物引用的新增与替换需可重复结算，不能在 `run()` 返回后独立写入 |
| `resetInTransaction(tx, task)` | 重新开始，清空旧检查点、结果和明细前 | 使用重置前的任务记录释放旧产物或重置关联状态；不能把输入文件一并释放而使新一轮无法读取 |
| `cleanupInTransaction(tx, task)` | 单个删除、批量删除和保留期清理 | 使用被删除任务记录释放全部关联引用；不能只覆盖某一种删除入口，底层文件交由统一 GC 回收 |

导入处理器的行事务将业务写入、成功明细与检查点一起提交；输入文件保留至任务记录删除，错误文件通过上述钩子结算、重置和清理。具体恢复与错误修正语义见[导入中心](./import-center.md#恢复重试与文件生命周期)。

系统任务使用 `persistSystemAsyncTask()` 明确保存租户及空创建者。`lockSystemTask()` 按类型、`dedupeKey` 业务去重键、租户和系统创建者定位并先锁任务，再锁领域记录；`retrySystemTaskInTransaction()` 旋转派发标识，事务内维护领域状态，提交后唤醒。权限发放和权限复核准备使用此运行时，工作流作业账本只承载流程内部作业。
