import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

const rootPkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
) as { version: string };

const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1] ?? '';
const isUserOrOrgPagesRepo = repositoryName.endsWith('.github.io');
const isGitHubPagesBuild = process.env.GITHUB_ACTIONS === 'true' && repositoryName.length > 0;

let base = '/';

if (isGitHubPagesBuild) {
  base = isUserOrOrgPagesRepo ? '/' : `/${repositoryName}/`;
}

export default withMermaid(defineConfig({
  lang: 'zh-CN',
  title: 'Zenith Admin',
  description: 'Zenith Admin 文档站：项目介绍、快速开始、开发说明与更新记录。',
  base,
  cleanUrls: true,
  lastUpdated: true,
  vite: {
    define: {
      __ZN_VERSION__: JSON.stringify(rootPkg.version),
    },
    optimizeDeps: {
      // mermaid 由 vitepress-plugin-mermaid 在 node_modules 内部引入，Vite 不会自动发现；
      // 显式预构建以处理其 CJS 依赖（如 fastdom）的 ESM 互操作
      include: ['mermaid'],
    },
  },
  themeConfig: {
    siteTitle: 'Zenith Admin',
    logo: '/favicon.svg',
    lastUpdated: {
      text: '最后更新于',
      formatOptions: {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      },
    },
    nav: [
      { text: '首页', link: '/' },
      { text: '快速开始', link: '/guide/getting-started' },
      { text: '产品', link: '/product/overview' },
      {
        text: '开发',
        items: [
          { text: '后端 API 规范', link: '/backend/api-conventions' },
          { text: '后端测试', link: '/backend/testing' },
          { text: '领域事件与持久化 Outbox', link: '/backend/domain-events' },
          { text: '任务中心', link: '/backend/task-center' },
          { text: '导出中心', link: '/backend/export-center' },
          { text: '导入中心', link: '/backend/import-center' },
          { text: '接口限流', link: '/backend/rate-limit' },
          { text: '前端 UI 规范', link: '/frontend/ui-conventions' },
          { text: 'AI 辅助开发', link: '/ai/' },
        ],
      },
      {
        text: '业务模块',
        items: [
          { text: '权限与组织', link: '/iam/' },
          { text: '物联网', link: '/iot/' },
          { text: '营销活动', link: '/marketing/' },
          { text: '短链', link: '/short-link/' },
          { text: '个人中心与我的签名', link: '/iam/profile' },
          { text: '平台基础能力', link: '/platform/' },
          { text: '物联网', link: '/iot/' },
          { text: '营销活动', link: '/marketing/' },
          { text: '短链', link: '/short-link/' },
          { text: '会话中心', link: '/chat/' },
          { text: '会员中心', link: '/member/' },
          { text: '通知中心', link: '/notification/' },
          { text: '文件与存储', link: '/storage/' },
          { text: '企业网盘', link: '/drive/' },
          { text: '知识中心', link: '/wiki/' },
          { text: 'CMS 内容管理', link: '/cms/' },
          { text: 'AI 能力', link: '/ai-platform/' },
          { text: '工作流', link: '/workflow/' },
          { text: '规则中心', link: '/rules/' },
          { text: '支付中心', link: '/payment/' },
          { text: '数据分析', link: '/analytics/' },
          { text: '报表中心', link: '/report/' },
          { text: '微信公众号', link: '/mp/' },
          { text: '开放平台', link: '/open-platform/' },
        ],
      },
      {
        text: '运维与安全',
        items: [
          { text: '系统运维', link: '/ops/' },
          { text: '安全体系', link: '/backend/security' },
          { text: 'IP 访问控制', link: '/backend/ip-access' },
          { text: '定时任务', link: '/backend/cron-jobs' },
          { text: '数据保留', link: '/backend/data-retention' },
          { text: '多租户指南', link: '/backend/multi-tenant' },
        ],
      },
      { text: 'Changelog', link: '/changelog/' },
    ],
    search: {
      provider: 'local',
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/zenith-foundry/zenith-admin' },
    ],
    footer: {
      message: 'Built with VitePress for local documentation preview.',
      copyright: 'Copyright © 2026 Zenith Admin',
    },
    sidebar: [
      {
        text: '开始使用',
        collapsed: false,
        items: [
          { text: '快速开始', link: '/guide/getting-started' },
          { text: 'Demo 演示模式', link: '/guide/demo-mode' },
          { text: '本地开发', link: '/guide/development' },
          { text: '项目结构', link: '/guide/project-structure' },
          { text: '部署说明', link: '/guide/deployment' },
          { text: 'Docker 部署', link: '/guide/docker' },
          { text: '子路径部署与存储隔离', link: '/guide/browser-storage-isolation' },
          { text: 'PWA 支持', link: '/guide/pwa' },
          { text: 'Electron 客户端', link: '/guide/electron' },
          { text: '项目维护', link: '/guide/contributing' },
          { text: '文档维护规范', link: '/guide/documentation-standards' },
        ],
      },
      {
        text: '产品与能力',
        collapsed: false,
        items: [
          { text: '产品概览', link: '/product/overview' },
          { text: '功能模块', link: '/product/features' },
        ],
      },
      {
        text: '开发规范',
        collapsed: false,
        items: [
          { text: 'API 规范', link: '/backend/api-conventions' },
          { text: '后端测试', link: '/backend/testing' },
          { text: 'Swagger / OpenAPI', link: '/backend/swagger' },
          { text: '功能授权与防漏检查', link: '/backend/licensing' },
          { text: '请求上下文与当前用户', link: '/backend/request-context' },
          { text: '任务中心', link: '/backend/task-center' },
          { text: '导出中心', link: '/backend/export-center' },
          { text: '导入中心', link: '/backend/import-center' },
          { text: '接口限流', link: '/backend/rate-limit' },
          { text: '数据库与迁移', link: '/backend/database' },
          { text: '数据库事务', link: '/backend/database-transactions' },
          { text: '数据库操作规范', link: '/backend/database-operations' },
          { text: '前端 UI 规范', link: '/frontend/ui-conventions' },
          { text: '认证与请求', link: '/frontend/auth-request' },
          { text: '路由与菜单', link: '/frontend/routing' },
          { text: '数据获取与服务端状态', link: '/frontend/data-fetching' },
          { text: '公共组件', link: '/frontend/components' },
          { text: '文件预览组件', link: '/frontend/file-preview' },
          { text: '打包与首屏性能', link: '/frontend/bundle-performance' },
        ],
      },
      {
        text: '业务模块',
        collapsed: false,
        items: [
          { text: '权限与组织', link: '/iam/' },
          { text: '个人中心与我的签名', link: '/iam/profile' },
          { text: '平台基础能力', link: '/platform/' },
          { text: '会话中心', link: '/chat/' },
          { text: '会员中心', link: '/member/' },
          {
            text: '通知中心',
            collapsed: true,
            items: [
              { text: '总览', link: '/notification/' },
              { text: 'App 推送', link: '/notification/push' },
            ],
          },
          { text: '文件与存储', link: '/storage/' },
        ],
      },
      {
        text: '企业网盘',
        collapsed: true,
        items: [
          { text: '总览', link: '/drive/' },
          { text: '空间与权限', link: '/drive/spaces-permissions' },
          { text: '文件管理与治理', link: '/drive/files-governance' },
          { text: '架构与接口', link: '/drive/reference' },
        ],
      },
      {
        text: '知识中心',
        collapsed: true,
        items: [
          { text: '总览', link: '/wiki/' },
          { text: '空间与权限', link: '/wiki/spaces-permissions' },
          { text: '文档管理与阅读', link: '/wiki/documents' },
          { text: '协作与审批', link: '/wiki/collaboration-approval' },
          { text: '治理、统计与设置', link: '/wiki/governance-stats-settings' },
          { text: '数据模型与接口速查', link: '/wiki/reference' },
        ],
      },
      {
        text: 'CMS 内容管理',
        collapsed: true,
        items: [
          { text: '总览', link: '/cms/' },
          { text: '内容管线', link: '/cms/content-pipeline' },
          { text: '内容模型', link: '/cms/content-models' },
          { text: '主题与模板开发', link: '/cms/themes' },
          { text: '渲染与静态化', link: '/cms/static-and-render' },
          { text: '发布单与公开代次', link: '/cms/publication-generations' },
          { text: '站群与内容分发', link: '/cms/site-groups-and-distribution' },
          { text: 'SEO 与流量', link: '/cms/seo' },
          { text: '全文检索', link: '/cms/search' },
          { text: '行为采集与统计', link: '/cms/telemetry' },
          { text: '互动与运营', link: '/cms/interaction' },
          { text: '开放能力', link: '/cms/open-api' },
        ],
      },
      {
        text: 'AI 能力',
        collapsed: true,
        items: [
          { text: '总览', link: '/ai-platform/' },
          { text: '智能对话', link: '/ai-platform/chat' },
          { text: '模型接入', link: '/ai-platform/providers' },
          { text: '智能体', link: '/ai-platform/agents' },
          { text: '知识库 RAG', link: '/ai-platform/knowledge' },
          { text: '工具与函数调用', link: '/ai-platform/tools' },
          { text: '提示词模板', link: '/ai-platform/prompts' },
          { text: '模型评测', link: '/ai-platform/eval' },
          { text: 'Mastra Studio', link: '/ai-platform/studio' },
          { text: '运营与治理', link: '/ai-platform/operations' },
          { text: '安全与合规', link: '/ai-platform/security' },
          { text: '数据模型与接口', link: '/ai-platform/reference' },
        ],
      },
      {
        text: '微信公众号',
        collapsed: true,
        items: [
          { text: '总览', link: '/mp/' },
          { text: '公众号账号', link: '/mp/accounts' },
          { text: '消息回调接入', link: '/mp/callback' },
          { text: '粉丝、标签与会员', link: '/mp/fans' },
          { text: '消息与自动回复', link: '/mp/messages' },
          { text: '多客服会话治理', link: '/mp/customer-service' },
          { text: '菜单管理', link: '/mp/menus' },
          { text: '素材与图文草稿', link: '/mp/materials' },
          { text: '群发、模板与二维码', link: '/mp/marketing' },
          { text: '网页授权与 JS-SDK', link: '/mp/web-dev' },
          { text: '数据统计与内容安全', link: '/mp/statistics' },
        ],
      },
      {
        text: '开放平台',
        collapsed: true,
        items: [
          { text: '总览', link: '/open-platform/' },
          { text: '快速接入', link: '/open-platform/quickstart' },
          { text: '应用与凭证', link: '/open-platform/apps' },
          { text: 'OAuth 2.1 授权', link: '/open-platform/oauth2' },
          { text: 'OIDC Provider 与 SAML IdP', link: '/open-platform/sso-provider' },
          { text: '签名与网关', link: '/open-platform/gateway-signature' },
          { text: 'Scope 与限流', link: '/open-platform/scopes-rate-limits' },
          { text: 'Webhook', link: '/open-platform/webhooks' },
          { text: '调用统计与调试台', link: '/open-platform/stats-debug' },
          { text: '开放 API 目录', link: '/open-platform/api-reference' },
        ],
      },
      {
        text: '工作流',
        collapsed: true,
        items: [
          { text: '总览', link: '/workflow/' },
          { text: '快速开始与角色入口', link: '/workflow/quick-start' },
          { text: '引擎架构与执行模型', link: '/workflow/architecture' },
          {
            text: '流程管理',
            items: [
              { text: '流程定义与设计器', link: '/workflow/designer' },
              { text: '节点配置', link: '/workflow/node-config' },
              { text: '表单设计与运行时', link: '/workflow/form-design' },
              { text: '流程模板', link: '/workflow/templates' },
            ],
          },
          {
            text: '审批中心',
            items: [
              { text: '实例生命周期', link: '/workflow/instance-lifecycle' },
              { text: '审批、任务与协作', link: '/workflow/approval' },
              { text: '审批单打印与存证', link: '/workflow/print-and-archive' },
              { text: '移动审批轻页', link: '/workflow/mobile-approval' },
            ],
          },
          {
            text: '集成与自动化',
            items: [
              { text: '触发器与外部审批', link: '/workflow/trigger-nodes' },
              { text: '事件总线与事件订阅', link: '/workflow/event-bus' },
              { text: '连接器', link: '/workflow/connectors' },
              { text: '远程数据源', link: '/workflow/data-sources' },
              { text: '流程自动化', link: '/workflow/automations' },
              { text: '定时发起', link: '/workflow/schedules' },
              { text: '业务模块接入', link: '/workflow/business-integration' },
            ],
          },
          {
            text: '运维与治理',
            items: [
              { text: '流程监控与分析', link: '/workflow/monitoring-operations' },
              { text: '任务监控', link: '/workflow/task-monitor' },
              { text: '作业执行与恢复', link: '/workflow/jobs' },
              { text: '引擎诊断、健康与运行配置', link: '/workflow/engine-health' },
              { text: '补偿与 Saga', link: '/workflow/compensation' },
              { text: '权限与范围控制', link: '/workflow/permissions' },
            ],
          },
        ],
      },
      {
        text: '规则中心',
        collapsed: true,
        items: [
          { text: '总览', link: '/rules/' },
          { text: '决策表', link: '/rules/decision-tables' },
          { text: '决策流', link: '/rules/flows' },
          { text: '评分卡', link: '/rules/scorecards' },
          { text: '名单库', link: '/rules/lists' },
          { text: '求值接入', link: '/rules/evaluation' },
          { text: '执行留痕', link: '/rules/executions' },
          { text: '接口与数据模型速查', link: '/rules/reference' },
        ],
      },
      {
        text: '支付中心',
        collapsed: true,
        items: [
          { text: '总览', link: '/payment/' },
          { text: '渠道适配与配置', link: '/payment/channels' },
          { text: '业务接入', link: '/payment/integration' },
          { text: '业务接入实战示例', link: '/payment/integration-example' },
          { text: '异步通知与对账', link: '/payment/callback' },
          { text: '生产对账操作', link: '/payment/reconciliation' },
          { text: '安全设计', link: '/payment/security' },
          { text: '后台管理页面', link: '/payment/admin' },
        ],
      },
      {
        text: '数据分析',
        collapsed: true,
        items: [
          { text: '总览', link: '/analytics/' },
          { text: '埋点采集 SDK', link: '/analytics/tracking' },
          { text: '行为分析', link: '/analytics/behavior' },
          { text: '数据管理', link: '/analytics/data-management' },
          { text: '错误监控', link: '/analytics/error-monitoring' },
          { text: '会话回放', link: '/analytics/session-replay' },
          { text: '架构与数据模型', link: '/analytics/architecture' },
          { text: '容量演进与架构触发条件', link: '/analytics/capacity' },
        ],
      },
      {
        text: '报表中心',
        collapsed: true,
        items: [
          { text: '总览', link: '/report/' },
          {
            text: '数据接入',
            items: [
              { text: '数据源接入', link: '/report/datasources' },
              { text: '数据集与数据加工', link: '/report/datasets' },
            ],
          },
          {
            text: '设计与消费',
            items: [
              { text: '仪表盘设计', link: '/report/dashboards' },
              { text: '数据大屏', link: '/report/data-screen' },
              { text: '类 Excel 打印报表', link: '/report/print-reports' },
              { text: '分享 / 订阅 / 嵌入 / 协作', link: '/report/sharing' },
            ],
          },
          {
            text: '智能能力',
            items: [
              { text: 'AI 问数与数据预警', link: '/report/ai-and-alerts' },
              { text: '智能问数 ChatBI', link: '/report/chatbi' },
            ],
          },
          {
            text: '平台治理',
            items: [
              { text: '指标中心', link: '/report/metrics' },
              { text: '数据质量', link: '/report/quality' },
              { text: '数据填报', link: '/report/fill' },
              { text: '资源治理', link: '/report/governance' },
              { text: '资产目录', link: '/report/assets' },
            ],
          },
          {
            text: '运行时',
            items: [
              { text: '取数运行时与可靠投递', link: '/report/runtime-governance' },
            ],
          },
        ],
      },
      {
        text: '系统运维与可观测',
        collapsed: true,
        items: [
          { text: '系统运维总览', link: '/ops/' },
          { text: '终端与文件', link: '/ops/terminal' },
          { text: '主机与中间件', link: '/ops/host-infra' },
          { text: '数据库、缓存与保留策略', link: '/ops/data-platform' },
          { text: '监控与告警', link: '/ops/observability' },
          { text: 'OpenTelemetry 观测', link: '/ops/opentelemetry' },
          { text: '异常日志（服务端异常）', link: '/backend/error-tracking' },
          { text: '应用版本与在线升级', link: '/ops/app-releases' },
          { text: '接口与页面速查', link: '/ops/reference' },
          { text: '定时任务', link: '/backend/cron-jobs' },
          { text: '数据保留', link: '/backend/data-retention' },
          { text: '维护模式', link: '/backend/maintenance-mode' },
          { text: '操作日志与变更记录', link: '/backend/audit-log-changes' },
        ],
      },
      {
        text: '安全与基础设施',
        collapsed: true,
        items: [
          { text: '安全体系', link: '/backend/security' },
          { text: 'IP 访问控制', link: '/backend/ip-access' },
          { text: '幂等防重复提交', link: '/backend/idempotency' },
          { text: 'OAuth 第三方登录', link: '/backend/oauth' },
          { text: '多租户指南', link: '/backend/multi-tenant' },
          { text: '运行时设置', link: '/backend/settings' },
          { text: '外呼 HTTP 客户端', link: '/backend/http-client' },
          { text: 'HTTP 流量日志', link: '/backend/http-logging' },
          { text: 'WebSocket 事件清单', link: '/backend/websocket-events' },
          { text: 'WebRTC 音视频通话', link: '/backend/webrtc-calls' },
        ],
      },
      {
        text: 'AI 辅助开发',
        collapsed: true,
        items: [
          { text: '概览', link: '/ai/' },
          { text: 'AGENTS.md', link: '/ai/agents' },
          { text: 'Zenith Skill', link: '/ai/skills' },
        ],
      },
      {
        text: '参考资料',
        collapsed: true,
        items: [{ text: 'Changelog', link: '/changelog/' }],
      },
    ],
    outline: {
      level: [2, 3],
      label: '页面导航',
    },
    docFooter: {
      prev: '上一页',
      next: '下一页',
    },
  },
  head: [
    ['link', { rel: 'icon', href: `${base}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#3b82f6' }],
  ],
}));
