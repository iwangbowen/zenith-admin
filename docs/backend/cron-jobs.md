# 定时任务

系统使用 pg-boss 调度管理员配置的业务定时任务 `cron_jobs` 和代码声明的系统级任务 `system-scheduler`。

## 业务定时任务

数据表：

- `cron_jobs`
- `cron_job_logs`

路由挂载在 `/api/cron-jobs`，实现文件为 `packages/server/src/routes/tasks/cron-jobs.ts`。

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/` | `system:cronjob:list` | 分页查询 |
| `GET` | `/{id}` | `system:cronjob:list` | 详情 |
| `POST` | `/` | `system:cronjob:create` | 创建 |
| `PUT` | `/{id}` | `system:cronjob:update` | 更新 |
| `DELETE` | `/{id}` | `system:cronjob:delete` | 删除 |
| `POST` | `/{id}/run` | `system:cronjob:execute` | 手动执行 |
| `GET` | `/{id}/logs` | `system:cronjob:list` | 单任务执行日志 |
| `GET` | `/logs` | `system:cronjob:list` | 全部执行日志，支持 `jobId` / `status` / `keyword` / `startTime` / `endTime` 筛选 |
| `DELETE` | `/logs/clean` | `system:cronjob:delete` | 清理所有任务的执行日志，`days=0` 表示全部 |
| `DELETE` | `/{id}/logs/clean` | `system:cronjob:delete` | 只清理指定任务的执行日志，`days=0` 表示该任务全部日志 |
| `GET` | `/stats?days=14` | `system:cronjob:list` | 执行概览统计：今日 / 昨日同时段 / 周期与上一周期汇总、调度器状态、健康提醒、逐任务指标、每日趋势、星期 × 小时分布、失败原因聚合、下次执行 |
| `GET` | `/{id}/stats?days=14` | `system:cronjob:list` | 单任务下钻：周期汇总与环比、每日趋势、耗时散点、调度延迟分布、最近失败 / 超时、未来 10 次执行 |

任务字段包括 `name`、`cronExpression`、`handler`、`params`、`status`、`retryCount`、`retryInterval`、`retryBackoff`、`monitorTimeout`（秒）和最近运行结果。

「全部执行日志」与单任务日志抽屉均提供「清除全部日志」。操作需要相应权限和二次确认。
清除不受列表筛选条件限制；单任务抽屉始终带任务 ID，不能清理其它任务的日志。省略 `days` 默认保留 180 天，
只有明确的 `0` 才不限制时间。清除仅影响执行日志及其统计，任务配置和最近运行字段不变。

`cron_job_logs` 每条执行记录除状态 / 耗时 / 输出外，还记录执行上下文：

| 列 | 含义 |
| --- | --- |
| `trigger` | 触发方式：`schedule` 计划 / `manual` 手动 / `retry` pg-boss 失败重试 |
| `attempt` | 重试序号，0 = 首次 |
| `scheduled_at` / `latency_ms` | 计划触发时刻与调度延迟（生成列 = `started_at − scheduled_at`） |
| `error_message` | 失败 / 超时原因（与正常 `output` 分离，供失败原因聚合） |
| `node_id` | 执行节点 `hostname:pid` |
| `triggered_by` | 手动执行的操作人 |

状态含 `timeout`：worker 按任务 `monitorTimeout`（秒）计时，到点未完成即记为超时并抛错交给 pg-boss 重试策略；
Worker 对账时将失联节点的 `running` 记录关闭为失败。

执行概览的健康判定阈值（连续失败次数、成功率下限、P95 / 平均倍数、接近超时比例、未按计划执行容差）
统一定义在 `packages/shared/src/platform/cron-health.ts`，服务端聚合与 Demo Mock 共用。

### 在 pg-boss 上的映射

业务定时任务与系统级周期任务各占**一条**调度队列，规则相同（`packages/server/src/lib/pg-boss-scheduler.ts`）：

| 概念 | 实现 |
| --- | --- |
| 队列 | `cron-jobs`（业务定时任务）与 `system-recurring`（系统级周期任务），policy `stately`，`heartbeatSeconds: 60`，排队保留 7 天、完成后 1 天删除（执行历史以 `cron_job_logs` / `system_scheduler_runs` 为准），积压超过 200 条触发 `queue_backlog` 警告；队列启用 `notify: true` 配合 LISTEN/NOTIFY 低延迟唤醒，Worker 启用 `burstWhenBatchFull` 在取满时连续取空 |
| 任务 → schedule | 每个启用任务是所属队列上的一条 keyed schedule（业务任务 `key = jobId`，系统任务 `key = 任务名`），`schedule()` 按 (队列, key) 幂等 upsert；停用 / 删除时 `unschedule(key)` 并取消其尚未开始的作业 |
| 不重叠执行 | 作业带 `singletonKey = key`，`stately` 保证同一任务最多「1 条排队 + 1 条执行中」：执行时间超过周期只补跑一次，不会无限积压 |
| 重试 / 超时 | 作业级参数显式下发，不依赖队列默认值：业务任务按自身 `retryLimit` / `retryDelay` / `retryBackoff`（含 `retryLimit: 0`），系统任务固定 `retryLimit: 0`（幂等扫描，等下一周期）；超时由 worker 内按 `monitorTimeout` 判定并记为 `timeout`，pg-boss 的 `expireInSeconds` 只作兜底（`monitorTimeout + 30s`，未配置超时时取 pg-boss 上限 14 天，避免默认 15 分钟过期把正常执行的作业判死后重叠执行） |
| worker | 每个 worker 角色进程对每条队列只 `work()` 一次，`localConcurrency: 8`（8 个轮询 worker 各取 1 条），`burstWhenBatchFull: true`，执行期间自动续心跳；进程崩溃后作业约 1~2 分钟内被判定失联并按重试策略处理 |
| 手动执行 | `send()` 同 key 作业，本进程持有 worker 时 `notifyWorker()` 立刻取用；队列 `notify: true` + LISTEN/NOTIFY 会让任意进程（含 API 角色）写入的作业毫秒级唤醒 Worker，轮询仍作为兜底；该任务已有排队作业时本次触发与之合并，只返回提示 |
| 进程角色 | 迁移步骤安装 pg-boss schema、准备共享队列与支撑队列（含死信队列）并应用系统调度默认配置。API 与 Worker 装配同一份目录并校验队列策略、分区、通知与死信声明。API 负责投递和调度管理；Worker 绑定共享消费者和账本扫描。节点亲和任务由资源所在进程执行。节点心跳记录角色，节点 ID 为 `hostname:pid` |
| 调度对账 | 持有对账权的 Worker 同步启用任务与 schedule。仍有作业的未声明共享队列保留并告警，部署时显式退役。节点亲和队列按心跳回收，系统任务 `scheduler-node-queue-gc` 每十分钟补做回收与对账。已有队列策略或分区配置与声明冲突时迁移报错，保留队列内容；`partition` 不可热改，需重建队列后再迁移 |

**Cron / 规则表达式与补齐策略**：管理端支持 5/6 段 Cron 与 RFC 5545 RRULE（`FREQ=` 或 `DTSTART/RRULE` 行），并可按任务选择 `schedulePrecision: minute | second` 与 `missedPolicy: skip | once`。
分钟级（默认）注册到 pg-boss 前通过 `schedulerExpression()` 去掉 6 段表达式的秒位；秒级保留 6 段表达式并设置 `precision: 'second'`，按秒触发；RRULE 原样注册并由 pg-boss 按规则求值。校验与下次执行预览统一走 pg-boss 的 `previewSchedule()`（未初始化调度器时测试回退 cron-parser），列表的 `nextRunAt`、统计概览与「未按计划执行」检测使用同一时区与表达式口径。
`missedPolicy: once` 用于补跑停机 / 部署期间错过的最近一次触发（pg-boss 只发一条，不区分迟到）；默认 `skip` 等下一周期。系统周期任务 `data-retention`、`license-inspection`、`tenant-expiry-check` 已显式开启 `once`，其余扫描型任务保持默认跳过；RRULE 任务暂不参与「未按计划执行」推导。

### 调度器健康

`GET /stats` 的 `scheduler` 段除节点心跳、WIP 与 pg-boss 运维警告外，还包含：

| 字段 | 来源 |
| --- | --- |
| `schemaVersion` / `schemaDriftOk` / `schemaDriftIssues` | `boss.schemaVersion()` + `boss.detectSchemaDrift()`，启动时检查并随心跳每 10 分钟复检；有漂移时进 `schema_drift` 警告 |
| `maintaining` | `boss.isMaintaining()`，本节点是否正在执行维护 |
| `bamPending` / `bamFailed` | `boss.getBamStatus()` 后台异步迁移（大索引重建等）计数；失败进 `bam_failed` 警告 |
| `scheduleMissing` / `scheduleOrphans` | 只读对账 `cron_jobs` 与 `getSchedules('cron-jobs')`：启用却无 schedule 的任务、有 schedule 却已停用 / 不存在的 key |

运维警告（`boss.on('warning')`，含 `queue_backlog` / `queue_paused` / `listen_notify_unavailable` / `xmin_horizon` / `index_bloat` 等）同时开启 `persistWarnings`
落到 `pgboss.warning` 表保留 7 天，各节点最近 20 条随心跳写入 `system_scheduler_nodes.metadata`，概览合并所有在线节点展示。
实例启用 `useListenNotify`（监听连接计入连接预算 `listen: 2`）与 `persistQueueStats`（队列统计保留 7 天），并设置 `instanceName` 区分 api / worker；
`GET /api/system-scheduler/runtime` 返回队列运行时快照（暂停态、死信、通知、分区、`readyOldestSeconds`、等待 / 执行 P95、吞吐增量）、pg-boss 实例注册表与持久化警告。

队列运维接口位于 `/api/system-scheduler/queues/{name}`：

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `POST /api/system-scheduler/queues/{name}/pause` | `system:scheduler:run` | 暂停领取新作业；进行中作业继续完成，生产端仍可继续入队 |
| `POST /api/system-scheduler/queues/{name}/resume` | `system:scheduler:run` | 恢复领取并唤醒本队列 Worker |
| `POST /api/system-scheduler/queues/{name}/redrive` | `system:scheduler:run` | 重放死信队列（`limit` 默认 1000，可指定 `sourceName`）；仅网盘渲染直连队列配置死信队列 `drive-renditions-dlq` |
| `GET /api/system-scheduler/queues/{name}/failed-jobs` | `system:scheduler:view` | 使用 `findJobs(where, orderBy)` 查询队列失败作业（按完成时间倒序） |

作业监控页的队列表展示暂停、NOTIFY、独立分区、延迟分位与死信数量，并提供暂停 / 恢复 / 重放按钮。

## Handler Registry

`packages/server/src/lib/pg-boss-scheduler.ts` 注册可被 `cron_jobs.handler` 引用的处理器：

- `echo`
- `databaseBackup`
- `publishScheduledAnnouncements`
- `cleanupTerminalRecordings`
- `finalizeStaleReplays`
- `sslCertificateInspection`
- `probeOpsHosts`
- `closeExpiredPaymentOrders`
- `executeDueDeductions`
- `syncPaymentDisputes`
- `paymentReconciliation`
- `dispatchNotifications`
- `aggregateNotificationDigests`
- `retryFailedSharing`
- `generateDailySettlements`
- `syncPaymentTransfers`
- `autoPaymentRecon`
- `analyticsRollupDaily`
- `analyticsSegmentRefresh`
- `evaluateErrorAlerts`
- `dispatchReportSubscriptions`
- `refreshReportMaterializations`
- `dispatchReportAlerts`

## 系统级调度任务

系统调度路由挂载在 `/api/system-scheduler`，实现文件为 `packages/server/src/routes/tasks/system-scheduler.ts`。权限：

- `system:scheduler:view`
- `system:scheduler:run`
- `system:scheduler:config`
- `system:scheduler:cleanup`
- `system:scheduler:alert`

运行日志的清除按钮支持一年前、六个月前、三个月前、一个月前及全部已结束日志的清除。
`POST /api/system-scheduler/runs/cleanup` 的 `days` 指定保留天数，`0` 表示全部；
省略 `days` 时按各任务的留存天数和保留条数执行策略清理。
清除范围只使用当前已提交查询的 `taskName`，不受类型、状态、告警或列表日期筛选影响；
未指定任务时作用于所有任务。所有清理方式均保留运行中的记录，不删除任务配置。

系统周期任务和共享队列由代码声明，运行日志写入 `system_scheduler_runs`，节点心跳写入 `system_scheduler_nodes`。

| 类型 | 注册方式 | pg-boss 载体 | 说明 |
| --- | --- | --- | --- |
| 周期任务（recurring） | `bootstrap/system-tasks.ts` 调用 `registerSystemRecurringJobs()` | `system-recurring` 队列上 `key = 任务名` 的 schedule | 使用 5 段 cron、`retryLimit: 0` 和 `stately` 策略。`timeoutMs` 是耗时告警阈值。`manualSingleton` 控制有运行中实例时能否手动触发 |
| 队列型 Worker（queue） | `bootstrap/scheduler-queues.ts` 调用 `registerSystemQueueWorker()` | 以任务名命名的队列，参数由 `queueOptions` 声明 | Worker 消费队列消息，例如任务中心共享车道和网盘渲染 |
| 账本执行池 | `bootstrap/scheduler-queues.ts` 调用 `registerSystemLedgerWorker()` | 短保留、无重试的合并唤醒队列，在系统调度中按 queue 类型展示 | Worker 在有空闲槽时领取业务账本。账本管理租约、时限、重试与结果，队列消息与短轮询唤醒扫描 |

页面上每个任务的「待 / 跑 / 延 / 败」读数来自 pg-boss 作业表：周期任务按 `system-recurring` 队列内的 `singletonKey`
统计，普通队列型任务按队列名统计。账本执行池的 pg-boss 读数只反映唤醒提示，不代表业务作业量；
工作流业务积压、在途、死信与执行槽使用[作业账本运行状态](../workflow/jobs.md#运行状态面板)。

常用周期任务如下。完整清单见系统调度的「系统任务」页和 `packages/server/src/bootstrap/system-tasks.ts`。

| name | 标题 | 模块 | cron |
| --- | --- | --- | --- |
| `data-retention` | 数据保留清理 | 系统管理 | `0 3 * * *` |
| `user-group-rule-sync` | 动态用户组成员校准 | 系统管理 | `50 1 * * *` |
| `license-inspection` | License 授权巡检 | 系统设置 | `10 1 * * *` |
| `tenant-expiry-check` | 租户到期巡检 | 租户管理 | `30 1 * * *` |
| `files-gc` | 托管文件孤儿对象回收 | 文件与存储 | `15 * * * *` |
| `export-file-cleanup` | 导出文件自动清理 | 导出中心 | `0 3 * * *` |
| `async-tasks-drain` | 异步任务兜底扫描 | 任务中心 | `* * * * *` |
| `scheduler-node-queue-gc` | 下线节点队列回收与孤儿对账 | 任务中心 | `*/10 * * * *` |
| `monitor-metrics-persist` | 系统指标与采样落库 | 系统监控 | `* * * * *` |
| `monitor-alert-evaluate` | 监控告警评估 | 系统监控 | `* * * * *` |
| `workflow-schedule-tick` | 工作流定时发起扫描 | 工作流 | `* * * * *` |
| `workflow-jobs-drain` | 工作流作业兜底扫描 | 工作流 | `* * * * *` |
| `workflow-engine-health-capture` | 流程引擎健康采集 | 工作流 | `*/5 * * * *` |
| `directory-sync-tick` | 通讯录同步调度扫描 | 通讯录同步 | `* * * * *` |
| `member-housekeeping` | 会员数据例行维护 | 会员中心 | `10 2 * * *` |
| `channel-scheduled-publish` | 频道定时消息发布 | 消息渠道 | `* * * * *` |
| `chat-scheduled-dispatch` | 聊天定时消息派发 | 会话中心 | `* * * * *` |
| `mp-kf-session-tick` | 公众号客服会话维护 | 公众号 | `* * * * *` |
| `mp-broadcast-tick` | 公众号群发任务扫描 | 公众号 | `* * * * *` |
| `wiki-governance-tick` | 知识中心治理扫描 | 知识中心 | `30 8 * * *` |
| `cms-scheduled-publish` | CMS 定时发布 | CMS 内容管理 | `* * * * *` |
| `cms-distribution-schedule` | CMS 定时内容分发 | CMS 内容管理 | `* * * * *` |
| `cms-recycle-cleanup` | CMS 回收站自动清理 | CMS 内容管理 | `50 3 * * *` |
| `drive-subscription-changes` | 网盘关注变更通知 | 企业网盘 | `* * * * *` |
| `drive-renditions-reconcile` | 网盘渲染任务补投 | 企业网盘 | `*/5 * * * *` |
| `drive-security-alerts` | 网盘异常行为告警 | 企业网盘 | `*/5 * * * *` |
| `drive-log-partitions` | 网盘日志分区维护 | 企业网盘 | `5 * * * *` |
| `drive-expiry-reminders` | 网盘外链 / 临时授权到期提醒 | 企业网盘 | `15 * * * *` |
| `short-link-daily-rollup` | 短链访问日聚合 | 短链服务 | `30 2 * * *` |
| `short-link-expiry-scan` | 短链过期提醒扫描 | 短链服务 | `0 9 * * *` |
| `app-webhook-delivery-retry` | 开放应用 Webhook 重试 | 开放平台 | `*/5 * * * *` |
| `open-api-call-log-rollup` | 开放 API 调用日志聚合 | 开放平台 | `20 1 * * *` |
| `report-dq-rule-scan` | 报表数据质量规则扫描 | 报表中心 | `* * * * *` |
| `report-sla-rule-scan` | 报表 SLA 规则扫描 | 报表中心 | `* * * * *` |
| `report-asset-deprecation-scan` | 报表资产弃用扫描 | 报表中心 | `5 * * * *` |
| `report-materialization-snapshot-cleanup` | 报表物化快照清理 | 报表中心 | `20 4 * * *` |
| `iot-offline-sweep` | IoT 设备离线扫描 | IoT 设备 | `* * * * *` |
| `iot-alarm-escalation-sweep` | IoT 告警升级扫描 | IoT 设备 | `* * * * *` |
| `iot-ota-timeout-sweep` | IoT OTA 超时收敛 | IoT 设备 | `* * * * *` |
| `iot-schedule-dispatch` | IoT 计划任务调度 | IoT 设备 | `* * * * *` |
| `iot-telemetry-rollup` | IoT 遥测小时聚合 | IoT 设备 | `*/10 * * * *` |
| `iot-telemetry-partition-maintain` | IoT 遥测分区维护 | IoT 设备 | `20 * * * *` |

共享执行队列与账本执行池如下。

| name | 标题 | 模块 | 载体 |
| --- | --- | --- | --- |
| `async-tasks.interactive` / `.batch` / `.maintenance` | 异步任务执行 Worker（三车道） | 任务中心 | 独立分区、`notify: true`、完成态保留 1 天，本地并发默认 4/2/1，租户组并发默认 4/2/1（`ASYNC_TASK_GROUP_CONCURRENCY_*`） |
| `domain-event-outbox` | 领域事件派发 | 平台 | 账本执行池，4 槽、2 秒轮询 |
| `domain-event-outbox-analytics` | 权威事件分析 | 平台 | 账本执行池，1 槽、2 秒轮询 |
| `workflow-ledger` | 工作流推进 Worker | 工作流 | 账本执行池，4 槽、2 秒轮询 |
| `workflow-ledger-outbound` | 工作流事件与外呼 Worker | 工作流 | 账本执行池，4 槽、2 秒轮询 |
| `app-webhook-deliveries` | 应用 Webhook 投递 | 开放平台 | 账本执行池，10 槽、2 秒轮询 |
| `drive-renditions` | 网盘渲染产物 | 企业网盘 | `retryLimit: 3`、`heartbeatSeconds: 60`、死信队列 `drive-renditions-dlq`，失败后可运维重放 |

工作流执行池共享 `workflow_jobs` 账本，按类型分别领取到期记录；分池、优先级公平领取、轮次 / 租约与重试回执见[作业执行与恢复](../workflow/jobs.md)。
`workflow-jobs-drain` 每分钟回收失效租约并补投唤醒，不执行业务 handler。

数据导出、审批单归档和填报同步使用任务中心任务类型，由共享车道执行。 [任务中心](./task-center.md#架构)

## 开发建议

- 新增业务可配置任务时，先注册 handler，再通过种子或管理端创建 `cron_jobs`。
- 在 `bootstrap/system-tasks.ts` 声明平台周期任务。长耗时、可重试或需要进度的批处理由周期任务触发，再交给任务中心执行。
- 共享队列和账本执行池在 `bootstrap/scheduler-queues.ts` 声明。运行迁移准备队列与调度，再启动接入与执行角色。 [部署指南](../guide/deployment.md#迁移与初始化)
- 周期任务使用两条调度队列的 keyed schedule。Cron 表达式按分钟设计，同一分钟可并发执行。需要顺序执行的工作合并到一个 handler，或通过工作流编排。
