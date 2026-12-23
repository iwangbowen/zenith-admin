import { defineConfig } from 'oxlint';

const sharedRootImports = [
  {
    name: '@zenith/shared',
    message:
      "请改用域子路径：'@zenith/shared/identity' | 'payment' | 'workflow' | 'cms' | 'report' | 'core' 等；种子数据用 '@zenith/shared/seed'。",
  },
];

const heavyImportPackages = [
  'exceljs',
  'pdfkit',
  'sharp',
  'cheerio',
  'dockerode',
  'mssql',
  'mysql2',
  '@opentelemetry/sdk-node',
  '@opentelemetry/exporter-trace-otlp-http',
  '@opentelemetry/instrumentation-undici',
  '@alicloud/*',
  'tencentcloud-sdk-*',
  'ali-oss',
  '@aws-sdk/*',
  'cos-nodejs-sdk-v5',
  'qiniu',
  '@baiducloud/sdk',
  '@azure/storage-blob',
  '@azure/identity',
  '@azure/arm-storage',
  'esdk-obs-nodejs',
  'pino-roll',
  'undici',
  'sanitize-html',
  'pinyin-pro',
  'ssh2',
  'ssh2-sftp-client',
  'node-pty',
  'svg-captcha',
  'file-type',
  '@node-saml/node-saml',
  'ldapts',
  '@hono/otel',
  'pg-boss',
  'react-dom/server',
  'source-map',
  'cron-parser',
  '@node-rs/bcrypt',
];

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('/', '\\x2f');
const heavyImportPattern = heavyImportPackages
  .map((pkg) => {
    if (pkg.endsWith('/*')) return `${escapeRegex(pkg.slice(0, -2))}\\x2f[^\\x2f]+(?:\\x2f.*)?`;
    if (pkg.endsWith('*')) return `${escapeRegex(pkg.slice(0, -1))}[^\\x2f]+(?:\\x2f.*)?`;
    return `${escapeRegex(pkg)}(?:\\x2f.*)?`;
  })
  .join('|');

const heavyImportRule = {
  // 仅限制静态值导入 / 值再导出；类型引用与动态 import() 懒加载入口保持合法。
  selector: `:matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration):not([importKind="type"])[source.value=/^(?:${heavyImportPattern})$/]`,
  message:
    '禁止顶层静态值导入重型依赖：改为 createRequire / 动态 import() / 现有懒加载入口，类型用 import type。见 constraints.md「重型依赖懒加载」。',
};

const notificationImportPatterns = [
  {
    group: ['**/lib/email'],
    importNames: ['sendMail'],
    message:
      '事件通知请改用 notify()（services/messaging/notification-outbox.service），邮件渠道由通知中心适配器负责。',
  },
  {
    group: ['**/lib/sms-sender'],
    importNames: ['sendSmsByProvider'],
    message: '事件通知请改用 notify()，短信渠道由通知中心适配器负责。',
  },
  {
    group: ['**/lib/webhook-notify'],
    importNames: ['sendWebhookNotification'],
    message: '事件通知请改用 notify()，Webhook 渠道由通知中心适配器负责。',
  },
  {
    group: ['**/chat/chat-notify.service'],
    importNames: ['notifyUserWithCard', 'notifyUsersWithCard'],
    message: '事件通知请改用 notify() 并指定 chat 渠道。',
  },
];

const routeImportPatterns = [
  {
    group: ['**/middleware/auth'],
    importNames: ['authMiddleware'],
    message: '登录令牌门禁由契约 access 自动装配：在契约操作上声明 access，路由只写 handler。',
  },
  {
    group: ['**/middleware/guard'],
    importNames: ['guard'],
    message: '权限 / 审计 / 功能门控由契约 access / audit / feature 自动装配，路由里不手写 guard()。',
  },
  {
    group: ['**/middleware/platform-admin'],
    importNames: ['platformAdminOnly'],
    message: "平台超管限定在契约 access 上写 platformOnly: true | 'multi-tenant'。",
  },
];

// 通知渠道收口：业务域一律通过 notify() 发事件通知，不得直接调底层渠道。
// 绕过统一入口就等于绕过收件人偏好、免打扰、幂等与派发留痕——
// 而「明明配好了却没人收到」的排查完全依赖这些留痕。
const notificationAllowlist = [
  // 通知中心自身：适配器与派发层就是要调底层渠道
  'src/lib/notification/**',
  // 消息域：邮件/短信/站内信的管理与手动发送接口
  'src/services/messaging/**',
  // 事务性发信，不属于事件通知：登录验证码、密码重置
  'src/services/identity/auth.service.ts',
  'src/services/member/member-sms.service.ts',
  'src/services/member/member-sms.service.test.ts',
  // 用户在流程/补偿动作里显式编排的发信节点，收件人与内容都由配置指定
  'src/services/workflow/workflow-connectors.service.ts',
  'src/lib/workflow-jobs/handlers/compensation-action.ts',
  // 订阅式投递：收件人来自订阅配置而非事件收件人模型
  'src/services/report/report-delivery.service.ts',
  'src/services/cms/cms-forms.service.ts',
];

const testFiles = ['src/**/*.test.ts', 'src/**/*.spec.ts', 'src/**/*.typecheck.ts'];

const partialRule = {
  selector: "CallExpression[callee.property.name='partial']",
  message:
    '禁止直接调用 .partial()：请改用 partialForUpdate()（@zenith/shared/core），否则字段省略时会注入 .default() 并覆盖未提交的字段。',
};

export default defineConfig({
  plugins: ['eslint', 'typescript', 'import', 'promise', 'node', 'vitest'],
  jsPlugins: [{ name: 'eslint-js', specifier: 'oxlint-plugin-eslint' }],
  ignorePatterns: ['dist/**', 'drizzle/**', 'node_modules/**', 'logs/**', 'storage/**'],
  env: { node: true },
  rules: {
    'typescript/no-explicit-any': 'warn',
    'no-unused-private-class-members': 'off',
    'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    // @zenith/shared 已按业务域拆分：根入口会把全部域拉进依赖图。
    'no-restricted-imports': ['error', { paths: sharedRootImports }],
    'eslint-js/no-restricted-syntax': ['error', partialRule],
    // promise 默认规则对 DOM/React 常用变量名 next / done 误报较多，其余规则保留；这里只关闭该条。
    'promise/no-callback-in-promise': 'off',
    'promise/no-multiple-resolved': 'error',
    'promise/no-return-wrap': 'error',
    'import/no-self-import': 'error',
    'import/no-absolute-path': 'error',
    'import/no-empty-named-blocks': 'error',
    'node/no-path-concat': 'error',
    'node/no-new-require': 'error',
    'node/no-exports-assign': 'error',
    'node/no-mixed-requires': 'error',
    'node/handle-callback-err': 'error',
    // vitest 默认 correctness 规则误报/噪声较多（如 expect(actual, message)、beforeEach 内断言、mock 泛型等），
    // 这里只保留 .only / .skip 防护，其余按需再逐步评估。
    'vitest/no-focused-tests': 'error',
    'vitest/no-disabled-tests': 'warn',
    'vitest/require-mock-type-parameters': 'off',
    'vitest/no-conditional-expect': 'off',
    'vitest/require-to-throw-message': 'off',
    'vitest/expect-expect': 'off',
    'vitest/valid-expect': 'off',
    'vitest/no-standalone-expect': 'off',
    'vitest/valid-describe-callback': 'off',
  },
  overrides: [
    // 重型依赖懒加载（constraints.md → 重型依赖懒加载）：仅允许类型引用；值引用必须走
    // createRequire / 动态 import() / lib 懒加载入口，避免进入 server 启动模块图。
    {
      files: ['src/**/*.ts'],
      excludeFiles: testFiles,
      rules: {
        'eslint-js/no-restricted-syntax': ['error', partialRule, heavyImportRule],
      },
    },
    // 通知渠道收口：豁免清单之外的文件（含测试）一律禁止直调底层渠道函数。
    {
      files: ['src/**/*.ts'],
      excludeFiles: notificationAllowlist,
      rules: {
        'no-restricted-imports': ['error', { paths: sharedRootImports, patterns: notificationImportPatterns }],
      },
    },
    // 路由门禁：后台登录令牌操作的认证 / 权限 / 平台超管限定 / 审计全部由契约 access 驱动，
    // defineContractRoute 自动装配；路由文件不得手写这三个中间件（app.contract.test 的「权限契约」在运行时二次对账）。
    {
      files: ['src/routes/**/*.ts'],
      excludeFiles: ['src/routes/**/ws-*.ts', ...testFiles],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: sharedRootImports,
            patterns: [...notificationImportPatterns, ...routeImportPatterns],
          },
        ],
      },
    },
    // 列表查询链路纪律（constraints.md → Shared 层 / Service 层 / WHERE 条件构造 / 分页格式）：
    // 入参类型只从契约派生、默认值只在契约声明、WHERE 静态条件直接写成 buildWhere 实参。
    {
      files: ['src/services/**/*.ts', 'src/lib/export-center/**/*.ts'],
      excludeFiles: testFiles,
      rules: {
        'eslint-js/no-restricted-syntax': [
          'error',
          partialRule,
          heavyImportRule,
          {
            selector: "TSInterfaceDeclaration TSPropertySignature[key.name='pageSize']",
            message:
              "禁止在 service 手写含 pageSize 的查询入参 interface：列表函数入参写 QueryOutputOf<typeof xxxContract.op>（@zenith/shared/core），筛选子集用 Omit<…, 'page' | 'pageSize'>。",
          },
          {
            selector: "CallExpression[callee.name='and'][arguments.length=1] > SpreadElement",
            message:
              '禁止 and(...conditions)：可选条件用 buildWhere(...)（lib/where-helpers）合并，静态条件直接写成实参。',
          },
          {
            selector: "CallExpression[callee.name='buildWhere'][arguments.length=1] > SpreadElement",
            message:
              '静态条件序列直接写成 buildWhere(cond1, flag ? cond2 : undefined, ...) 的实参，不要先攒 conditions 数组；只有循环 / 数据驱动拼装才保留数组并加 oxlint-disable 注明理由。',
          },
          {
            selector: 'ObjectPattern > Property[key.name=/^(page|pageSize)$/] > AssignmentPattern',
            message:
              '禁止在 service 重复分页默认值：page / pageSize 的默认值只在契约 paginationQuery 声明，入参类型用 QueryOutputOf 后二者为必填 number。',
          },
          {
            selector: "LogicalExpression[operator='??'][left.property.name=/^(page|pageSize)$/][right.type='Literal']",
            message:
              '禁止 q.page ?? 1 / q.pageSize ?? 10：分页默认值只在契约 paginationQuery 声明，入参类型用 QueryOutputOf。',
          },
          {
            selector:
              "CallExpression[callee.name='and'] > ConditionalExpression[alternate.type='Identifier'][alternate.name='undefined'], CallExpression[callee.name='and'] > ConditionalExpression[consequent.type='Identifier'][consequent.name='undefined'], CallExpression[callee.name='and'] > SpreadElement > ConditionalExpression",
            message:
              '含可选条件（flag ? cond : undefined / ...(x ? [x] : [])）的 WHERE 请用 buildWhere(...)（lib/where-helpers）合并；and(a, b) 只用于两个都必然存在的条件。',
          },
          {
            selector:
              "CallExpression[callee.property.name='offset'] > CallExpression.arguments[callee.name='pageOffset']",
            message:
              'SQL-builder 分页请用 withPagination(qb.$dynamic(), page, pageSize)（lib/where-helpers），不要手写 .limit(pageSize).offset(pageOffset(page, pageSize))；pageOffset 只用于 RQB 的 offset: 属性。',
          },
          {
            selector:
              "ReturnStatement > ObjectExpression:has(Property[key.name='list'] > ArrayExpression[elements.length=0]):has(Property[key.name='total'] > Literal[value=0]):has(Property[key.name='page'])",
            message:
              '空结果短路请用 emptyListResult(page, pageSize)（lib/list-query），不要手写 { list: [], total: 0, page, pageSize }。',
          },
        ],
      },
    },
    // Schema 层：通用列一律用 common.ts / core.ts 的列积木，表文件只写业务字段（constraints.md → Schema 层）
    {
      files: ['src/db/schema/**/*.ts'],
      excludeFiles: ['src/db/schema/common.ts', 'src/db/schema/core.ts'],
      rules: {
        'eslint-js/no-restricted-syntax': [
          'error',
          partialRule,
          heavyImportRule,
          {
            selector:
              "Property[key.name='id'] > CallExpression[callee.property.name='generatedAlwaysAsIdentity'][callee.object.callee.property.name='primaryKey'][callee.object.callee.object.callee.name='integer']",
            message:
              '自增整数主键请写 id: idColumn()（db/schema/common.ts），不要直写 integer().primaryKey().generatedAlwaysAsIdentity()。',
          },
          {
            selector:
              "Property[key.name='status'] > CallExpression[callee.property.name=/^(default|notNull)$/]:has(CallExpression[callee.name='statusEnum'])",
            message:
              "启用 / 禁用状态列请写 status: statusColumn() / statusColumn('disabled')（db/schema/common.ts），不要直写 statusEnum().notNull().default(...)。",
          },
          {
            selector:
              "Property[key.name='tenantId'] > CallExpression[callee.property.name='references'][callee.object.callee.name='integer']",
            message:
              "租户归属列请写 tenantId: tenantIdColumn() / tenantIdColumn('set null')（db/schema/core.ts），不要直写 integer().references(() => tenants.id, …)。",
          },
        ],
      },
    },
  ],
});
