# 产品概览

Zenith Admin 面向企业后台、运营平台和 SaaS 管理端。团队可以在同一套组织、权限和数据范围下管理业务，并复用审批、任务、通知、审计、文件存储和导入导出能力。

## 按场景了解产品

| 场景 | 能力与入口 |
| --- | --- |
| 企业管理与业务审批 | 管理用户、组织、角色及租户。员工从发起工作台提交申请，审批人可在后台或移动端办理。权限申请可进入审批、发放、撤销和复核流程。 [权限与组织](./features.md#权限与组织) [工作流与规则](./features.md#工作流与规则) |
| 会员经营与交易 | 运营人员管理等级、积分、卡券、钱包和 VIP，配置营销活动与触达。会员在前台查看权益、参与活动和购买服务，支付后台处理收款、退款与对账。 [会员运营与交易](./features.md#会员运营与交易) |
| 内容运营与团队协作 | CMS 管理站群、内容审批和前台发布。团队可在会话中心沟通，在知识中心维护文档，在企业网盘管理共享文件与外链。 [协作与内容](./features.md#协作与内容) |
| 产品分析与业务报表 | 数据分析覆盖埋点、转化、留存、性能与错误。报表中心用于接入业务数据、制作仪表盘和打印报表、开展填报与指标治理。 [数据分析与报表](./features.md#数据分析与报表) |
| AI 应用与系统集成 | 按需配置模型、知识库、智能体、工具与评测。第三方应用可通过开放平台访问授权 API，IoT 设备可上报数据并执行联动。 [AI 能力](./features.md#ai-能力) [开放平台与物联网](./features.md#开放平台与物联网) |
| 系统运维与交付 | 监控服务、SQL、后台作业和发布状态，处理告警与维护计划。通过应用版本和应用部署管理客户端升级及服务端制品。 [运维与可观测性](./features.md#运维与可观测性) |

## 使用入口

| 入口 | 使用者与用途 |
| --- | --- |
| 管理后台 `index.html` | 管理员、运营人员与办公用户，按权限使用业务菜单和审批中心 |
| 会员前台 `member.html` | 会员查看个人资料、权益、钱包、订单和活动。使用独立的会员账号与会话 |
| 移动审批 `approval.html` | 办理人员在移动设备上查看和处理审批任务。 [移动审批](../workflow/mobile-approval.md) |
| CMS 站点 | 访客访问站点内容。Server 按站点配置提供动态渲染或静态化产物。 [CMS 渲染与静态化](../cms/static-and-render.md) |
| 公开与嵌入页面 | 按发布或分享配置访问报表、收款链接、网盘外链与 AI 对话分享页。 [功能模块](./features.md) |
| PWA 与 Electron | Web 可配置为可安装的 PWA。Electron 封装管理后台，连接已部署的 Server 并支持在线升级。 [PWA](../guide/pwa.md) [Electron 客户端](../guide/electron.md) |
| Demo 演示站 | 在浏览器内使用模拟接口体验管理后台、会员前台和移动审批。 [Demo 演示模式](../guide/demo-mode.md) |

## 运行与扩展

Server 是基于 Hono 的模块化单体，以 PostgreSQL 保存业务数据，以 Redis 支撑会话、限流和跨进程实时推送。可由单进程承担全部角色，也可把 HTTP / WebSocket 接入与后台任务分别交给 API 和 Worker。租户隔离、数据范围和业务授权都在服务端执行。 [项目结构](../guide/project-structure.md) [多租户](../backend/multi-tenant.md)

| 层级 | 技术 |
| --- | --- |
| 后端 | Node.js 26、Hono v4、Drizzle ORM、PostgreSQL、Redis、pg-boss |
| Web | React 19、Vite 8、TanStack Router v1、TanStack Query v5、Semi Design v2 |
| AI | Mastra 管理模型、智能体、记忆、RAG 与评测 |
| 桌面 | Electron 45、electron-builder、electron-updater |
| 契约与文档 | 共享 Zod schema、OpenAPI、VitePress |

共享 API 契约由对应业务域维护，Server 路由、Web 请求、OpenAPI 和 Demo Mock 共同使用。需要增加业务模块时，可按契约、路由、服务与页面的链路查找入口。 [本地开发](../guide/development.md) [AI 辅助开发](../ai/index.md)

## 开始使用

- 启动真实后端、数据库和 Web。 [快速开始](../guide/getting-started.md)
- 查找每个模块的页面、能力与专题。 [功能模块](./features.md)
- 部署 API、Worker 和静态站点。 [部署说明](../guide/deployment.md) [Docker 部署](../guide/docker.md)
