# 后端条件性与横切能力

Step 1-7 主链路之外、按需接入的后端能力。约束条目见 [constraints.md](./constraints.md)。

| 能力 | 何时读 |
| --- | --- |
| [数据权限过滤（dataScope）](#数据权限过滤datascope) | Step 0 确认需要按部门隔离可见范围 |
| [多租户隔离（tenantScope）](#多租户隔离tenantscope) | Step 0 确认需要租户隔离 |
| [操作日志变更 diff](#操作日志变更-diff) | 写接口需在操作日志中展示变更前后快照 |
| [业务附件](#业务附件business_files) | 模块需要上传 / 展示附件 |
| [数据导出](#数据导出导出中心) | Step 0 确认需要导出 Excel / CSV |
| [外呼 HTTP 调用](#外呼-http-调用) | 需要调用第三方接口 |
| [重型依赖懒加载](#重型依赖懒加载) | 引入体积大或加载慢的 SDK |

---

## 数据权限过滤（dataScope）

### 前提：业务表有 `department_id`

```ts
export const xxxs = pgTable('xxxs', {
  // ...其他字段
  departmentId: integer().references(() => departments.id),
});
```

`department_id` 在创建时从创建人部门写入，之后**不跟随人员调岗变动**。
过滤逻辑是 `WHERE data.department_id IN (我的部门及子部门)`，而非反查创建人当前部门。

### 所有读取入口追加 scopeCondition

```ts
import { getDataScopeCondition } from '../../lib/data-scope';
import { currentUser } from '../../lib/context';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';

// 放入 CRUD service 的共享 buildXxxWhere()，让分页列表与 /all 下拉源复用同一访问边界
const scopeCondition = await getDataScopeCondition({
  currentUserId: currentUser().userId,
  deptColumn:  xxxs.departmentId,   // 目标表的 department_id 列
  ownerColumn: xxxs.createdBy,      // self 权限比较当前用户 ID，必须传所有者字段
});

const where = buildWhere(
  keywordCondition(q.keyword, [xxxs.name]),
  scopeCondition,                   // 无限制时为 undefined，buildWhere 自动忽略
);
```

若 Step 0 同时确认需要租户隔离，再把 `tenantCondition(xxxs, currentUser())` 追加到
`buildWhere()`；没有 `tenantId` 的表不能调用 `tenantCondition`。若实体有显式负责人字段
（如 `ownerId` / `userId`），`ownerColumn` 应使用该字段；用户表自身使用 `users.id`。

### 创建时写入部门

```ts
const [creator] = await db.select({ departmentId: users.departmentId })
  .from(users).where(eq(users.id, currentUser().userId)).limit(1);

await db.insert(xxxs).values({ ...data, departmentId: creator?.departmentId ?? null });
```

### dataScope 取值

| 值 | 含义 | 可见范围 |
| --- | --- | --- |
| `all` | 全部数据 | 所有记录（不过滤） |
| `dept` | 本部门 | 与当前用户同 `department_id` 的记录 |
| `self` | 仅本人 | 由 `ownerColumn = currentUserId` 标识的记录 |

---

## 多租户隔离（tenantScope）

仅当 `MULTI_TENANT_MODE=true` 时生效。先判定表归属：业务数据与租户级业务配置（会员等级 / 标签 / 签到规则 / 签到设置 / 签到里程碑 / 流程数据源等）带 `tenant_id`，启用严格租户 RLS；平台共享配置、平台运维、基础设施、CMS、租户目录、账户级个人偏好等平台级全局表不带 `tenant_id`，必须登记在 `tenant-table-audit.json` 并写清用途，管理接口按平台门禁处理。平台级全局表清单与分类见 [多租户指南](../../../../docs/backend/multi-tenant.md) 与 [全量数据表租户归属核查](../../../../docs/backend/tenant-table-audit.md)。

```ts
// Step 1：Schema —— 从 db/schema/pg-core.ts 导入 pgTable，自动装配 RLS 与策略
import { pgTable } from './pg-core';
import { tenantIdColumn } from './core';

export const xxxs = pgTable('xxxs', {
  // ...其他字段
  tenantId: tenantIdColumn(),
});
```

```ts
// Step 5：Service
import { tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { currentUser } from '../../lib/context';

const where = buildWhere(
  keywordCondition(q.keyword, [xxxs.name]),
  tenantCondition(xxxs, currentUser()),
);

await db.insert(xxxs).values({ ...data, tenantId: getCreateTenantId(currentUser()) });
```

- schema 文件**必须**从 `db/schema/pg-core.ts` 导入 `pgTable`（`payment/` 下从 `../pg-core`），**禁止**直接使用 `drizzle-orm/pg-core`；带 `tenant_id` 的表自动启用 `ENABLE RLS`、`tenant_isolation`（以及继承只读 / 自身更新 / 全局计数器等分类策略）；`db:generate` 包装脚本会为本次新增租户表自动补 `FORCE ROW LEVEL SECURITY` 并校验策略，`migrate.ts` 迁移后再次校验全部租户表的 `ENABLE` / `FORCE` / `tenant_isolation`，缺失时阻断启动
- `tenantCondition` 在多租户关闭时返回 `undefined`，**无需**额外判断是否开启——交给 `buildWhere` 过滤
- 平台超管处于「平台视角」时同样返回 `undefined`，可查看全量数据
- `getCreateTenantId` 在多租户关闭时返回 `null`，不影响写入
- 数据库层强制 RLS 是应用层过滤的兜底：业务运行时连接固定使用 `DATABASE_URL` 的 `zenith_app`（`NOBYPASSRLS`、非表 owner）；HTTP 请求由中间件自动设置会话 scope，SSR / 任务中心 / Outbox / 调度器 / 指标采样 / seed 等无请求入口必须显式包 `withSystemDbScope()` 或 `withDbScope()`（`db/scope.ts`），否则抛 `MissingDbScopeError`
- 租户级业务配置的默认数据由 seed 与 `createTenant()` 的 `provisionTenantDefaults()` 初始化平台默认行（`tenant_id IS NULL`）及每租户默认副本，新增同类配置表时必须同步补齐初始化与租户过滤
- 平台级全局表管理接口必须声明 `platformOnly: 'multi-tenant'`（公开只读 / 升级接口、CMS 站点 ACL、账户级通知偏好除外；通知偏好只读写当前登录用户自己的 `recipientType + recipientId`）；平台专属页面路径同步登记 `lib/page-access.ts` 的 `platformPaths`
- 新增或调整表归属分类时同步更新 `rls-table-classification.json` 与 `tenant-table-audit.json`；修改 schema / 分类后执行 `pnpm --filter @zenith/server run db:generate` 必须报告无 schema 漂移，并通过 `rls-baseline.test.ts`、`migration-baseline.test.ts`、`tenant-table-audit.test.ts`、`migration-rls.test.ts` 与 `packages/shared/src/contract-rls-gates.test.ts`；新增普通租户表走增量迁移即可，不需要重建基线
- 登录 / 续签 / 令牌校验等需要判断「租户是否可用」的位置，统一用同文件的 `isTenantActive({ status, expireAt })`（enabled 且未到期）或 `isTenantExpired({ expireAt })`（`expireAt <= now`），不要手写状态与到期比较

---

## 操作日志变更 diff

操作日志可记录实体的**操作前 / 后快照**，在日志详情弹窗中以表格 diff 展示变更字段。

| 层 | 位置 | 职责 |
| --- | --- | --- |
| DB | `operation_logs.before_data` / `after_data` | 存储 JSON 快照字符串 |
| 中间件 | `middleware/guard.ts` | 自动从响应体提取 `afterData`；提供 `setAuditBeforeData()` / `setAuditAfterData()` |
| 路由 | 需要 diff 的 PUT / DELETE / 分配类路由 | 注入快照 |
| 前端 | `OperationLogsPage.tsx → DiffTable` | 解析、比对、高亮变更行（无需改动） |

### 常规写接口

写操作**前**注入变更前快照，`guard` 会在 `next()` 后从 `{ code: 0, data: ... }` 响应体自动提取变更后快照：

```ts
import { setAuditBeforeData } from '../../middleware/guard';

const before = await ensureXxxExists(id);
// 有敏感字段时先排除
const { password: _pwd, ...safeBefore } = before;
setAuditBeforeData(c, safeBefore);
```

DELETE 的 `afterData` 通常为 null（响应 `data` 为 null），前端 diff 仅展示变更前列，属预期行为。

### 响应 `data=null` 的分配类接口

成员分配、页面访问 / 能力授权、数据权限设置等接口返回 `okBody(null, '保存成功')`，
只设 `beforeData` 会导致 diff 缺少变更后快照，**必须**在写操作后补 `setAuditAfterData`：

```ts
handler: async (c) => {
  const { id } = c.req.valid('param');
  const { userIds } = c.req.valid('json');

  setAuditBeforeData(c, await getXxxMembersBeforeAudit(id));
  await setXxxMembers(id, userIds);
  setAuditAfterData(c, await getXxxMembersBeforeAudit(id));

  return c.json(okBody(null, '保存成功'), 200);
},
```

快照 helper 命名为 `getXxxMembersBeforeAudit()` / `getXxxPermissionBeforeAudit()`；
返回主实体标识 + 关联 id 数组 + 轻量展示字段，避免把敏感字段或超大对象写进日志。

---

## 业务附件（`business_files`）

模块需要上传附件（公告、通知、工单等）时，复用系统统一的多态关联表，不要新建模块专属附件表。

| 层级 | 位置 | 职责 |
| --- | --- | --- |
| DB | `business_files` | 通用业务文件关联表（多态） |
| DB | `managed_files` | 文件元数据表（`id` 为 UUIDv7 字符串） |
| 枚举 | `business_type`（pgEnum，`db/schema/files.ts`） | 业务类型 |
| Service | `services/files/business-files.service.ts` | 通用附件 CRUD |
| 前端 | `components/FileAttachment` | 上传 / 预览 / 下载（内部已处理鉴权） |

### 1. 注册业务类型

```ts
// packages/server/src/db/schema/files.ts
export const businessTypeEnum = pgEnum('business_type', ['announcement', 'notice', /* 新增 */]);
```

```bash
pnpm run db:generate && pnpm run db:migrate
```

同步在 `shared/src/{业务域}/constants.ts` 追加常量数组与派生 union type。

### 2. Shared 层

```ts
// contracts/notices.ts：附件实体 schema，与通知实体一起进入契约响应
export const noticeAttachmentSchema = z.object({
  id: z.int(),
  fileId: z.string(),              // managed_files.id（UUIDv7 字符串）
  businessType: z.literal('notice'),
  businessId: z.int(),
  file: z.object({
    id: z.string(), originalName: z.string(), size: z.int(),
    mimeType: z.string().nullable(), extension: z.string().nullable(), url: z.string(),
  }),
  sortOrder: z.int(),
  createdAt: z.string(),
}).meta({ id: 'NoticeAttachment' });
export type NoticeAttachment = z.infer<typeof noticeAttachmentSchema>;

// validation.ts
export const createNoticeSchema = z.object({
  // ...其他字段
  fileIds: z.array(z.string().uuid()).optional().default([]),
});
```

### 3. Service：写入时保存关联

以下假定该 service 已按 [crud-backend.md](./crud-backend.md) 定义 `buildNoticeWhere`，
统一合并主键、dataScope 与 tenantScope。

```ts
import { saveBusinessFiles, listBusinessFiles } from '../../services/files/business-files.service';

export async function createNotice(data: CreateNoticeInput) {
  return db.transaction(async (tx) => {
    const [created] = await tx.insert(notices).values({ ... }).returning();
    if (data.fileIds?.length) await saveBusinessFiles(tx, 'notice', created.id, data.fileIds);
    return mapNotice(created);
  });
}

export async function updateNotice(id: number, data: UpdateNoticeInput) {
  await db.transaction(async (tx) => {
    const [updated] = await tx.update(notices).set({ ... })
      .where(await buildNoticeWhere({ id }))
      .returning({ id: notices.id });
    if (!updated) throw new HTTPException(404, { message: '通知不存在' });
    // 传了 fileIds 才替换关联（先删后插）
    if (data.fileIds !== undefined) await saveBusinessFiles(tx, 'notice', id, data.fileIds);
  });
  // 事务提交后再通过全局 db 读取详情，避免独立连接看不到未提交变更
  return getNoticeDetail(id);
}
```

### 4. 详情接口直接返回附件

标准做法是详情一次性带出附件，前端无需二次加载：

```ts
export async function getNoticeDetail(id: number) {
  const [row] = await db.select().from(notices).where(await buildNoticeWhere({ id }));
  if (!row) throw new HTTPException(404, { message: '通知不存在' });

  const [recipients, attachments] = await Promise.all([
    listNoticeRecipients(id),
    listBusinessFiles('notice', id),
  ]);
  return { ...mapNotice(row), recipients, attachments };
}
```

附件变体不得退回只按 `id` 查询或写入。

详情契约的 `response` 用 `noticeSchema.extend({ recipients: ..., attachments: z.array(noticeAttachmentSchema) })` 声明。

### 5. 前端

```tsx
import FileAttachment from '@/components/FileAttachment';

// 编辑
<FileAttachment mode="edit" value={attachments} onChange={setAttachments}
  title="附件" limit={10} maxSizeMB={50} accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg" />

// 查看
<FileAttachment mode="view" value={notice?.attachments} title="附件" />

// 提交时提取 fileIds
const payload = { ...values, fileIds: attachments.map((a) => a.fileId) };
```

- `fileId` / `fileIds` 一律按 UUIDv7 **字符串**处理，禁止当作数字 ID
- 文件内容 URL 为 `/api/files/{id}/content`
- 页面自行预览 / 下载时用 `fetchProtectedFile(url)` 取 Blob 再创建 object URL；
  需要新窗口打开时先拉 Blob 再打开 object URL

参考实现：`routes/messaging/announcements.ts`、`services/files/business-files.service.ts`、
`components/FileAttachment/index.tsx`、`utils/file-utils.tsx`。

---

## 数据导出（导出中心）

导出能力按[导出接入流程](./export-center.md)执行；后端约束见
[constraints.md → 数据导出](./constraints.md#数据导出)，前端约束见
[constraints-frontend.md → 导出配置](./constraints-frontend.md#导出配置)。
字段、参数、执行、授权证明、文件与留存机制见[导出中心](../../../../docs/backend/export-center.md)。

---

## 外呼 HTTP 调用

规则（一律经 `lib/http-client.ts`）见 [constraints.md → Route 层](./constraints.md#route-层step-6-7)，写法：

```ts
import { httpGet, httpPost, HttpClientError } from '../../lib/http-client';

const resp = await httpGet('https://api.example.com/users', { headers: { Authorization: token } });
if (!resp.ok) throw new HttpClientError('上游返回非 2xx', { status: resp.status, url: resp.url });
const data = await resp.json<{ id: number; name: string }>();

// POST JSON：对象自动 stringify 并补 Content-Type；同样必须检查 ok
const createResp = await httpPost('https://api.example.com/users', { name: 'Alice' });
if (!createResp.ok) {
  throw new HttpClientError('创建用户失败', { status: createResp.status, url: createResp.url });
}
```

| 参数 | 默认 | 何时设置 |
| --- | --- | --- |
| `timeout` | `0`（无超时） | 调用不可控的第三方接口，建议 `5000`–`10000` |
| `retries` | `0` | 上游偶发 5xx / 网络抖动，设 `1`–`3` |
| `retryDelay` | `300`（ms 基准） | 指数退避起点，通常无需改 |
| `proxy` | 无 | **仅由代码显式传入**，不读环境变量 |
| `baseURL` | 无 | url 为相对路径时拼接前缀 |
| `signal` | 无 | 与外部 `AbortController` 协作 |

网络错误、熔断、超时等没有 HTTP 响应的失败会由客户端抛出 `HttpClientError`
（`status === 0`，并携带 `url` / `headers` / `bodySnippet` / `cause`）。
上游 4xx / 5xx **不会自动抛错**，调用方必须检查 `resp.ok`，并按业务语义转换为
`HttpClientError`（正数 `status`）或 `HTTPException`。

```ts
try {
  const resp = await httpGet(url);
  if (!resp.ok) {
    throw new HttpClientError('上游返回非 2xx', { status: resp.status, url: resp.url });
  }
  return await resp.json();
} catch (err) {
  if (err instanceof HttpClientError) {
    throw new HTTPException(502, { message: '上游服务不可用' });
  }
  throw err;
}
```

无需调用方关心的内置能力：按 host 熔断（连续 5 次失败开启 30s 冷却，仅拦截**新发起**的请求，
不影响已建立的连接与流）、敏感 Header 日志脱敏、完整 pino 结构化日志。
详细 API 见 [docs/backend/http-client.md](../../../../docs/backend/http-client.md)。

### 流式 / SSE 消费注意事项

undici（Node 原生 fetch 的底层）默认 `bodyTimeout = 300s`——**两次收到 body 字节之间的空闲超时**，
不是请求总时长。消费外部 SSE / 流式响应时静默超过 5 分钟连接即断
（表现为 `TypeError: terminated`）。`headersTimeout` 同为 300s，对流式无影响（响应头即时返回）。

接外部 SSE 的三条原则：

1. **断线重连做主体**（`Last-Event-ID` / 游标续传 + 事件幂等处理），不是兜底——公网中间层
   （对方 LB、NAT、nginx `proxy_read_timeout`）同样会断静默连接，任何超时调参都替代不了重连
2. 无自定义 Header 鉴权时优先 `undici` 的 `EventSource`（自动重连内建）；需要 `Authorization`
   Header 时手写 fetch 重连循环，`bodyTimeout` 设有限值当死链探测，**不要**调成 0 裸挂
3. `httpRequest` 的 `timeout` 是硬超时（AbortController，会掐断整个流），流式调用保持默认 `0`

---

## 路由服务按需加载

路由文件与 OpenAPI 元数据始终由契约静态注册；只被请求处理过程异步调用的服务函数经 `lib/lazy-service.ts` 延迟加载，减少启动阶段的业务服务模块图：

```ts
import { lazyService } from '../../lib/lazy-service';

const { listXxx, getXxx } = lazyService(() => import('../../services/domain/xxx.service'));
```

- 仅用于 `export async function` / 异步箭头函数；同步映射、常量、对象导出（如 `defineCrudService` 实例）保留静态导入，类型使用 `import type`。
- 不得用 `lazyService` 包装同步函数：代理返回 Promise，会改变同步调用语义。
- 路由 handler 仍只取参、调用服务、返回信封；`mountCrud` 仍接收标准服务对象或其异步函数 bag。
- 测试通过 `vi.mock('../../services/...')` 替换服务模块时，动态 `import()` 仍会被拦截；路由文件不得改成 `createRequire` 同步加载服务模块。

## 重型依赖懒加载

禁用清单与判定规则见 [constraints.md → 重型依赖懒加载](./constraints.md#重型依赖懒加载server)。写法：

```ts
import { createRequire } from 'node:module';
import type ExcelJS from 'exceljs';                    // 类型引用：编译期擦除

// require() 返回 CJS module.exports 原对象，dev 与 prod 语义一致
const require = createRequire(import.meta.url);
const loadExcelJS = () => require('exceljs') as typeof import('exceljs');

export async function exportXxx(): Promise<ArrayBuffer> {
  const workbook = new (loadExcelJS().Workbook)();     // 使用时才触发加载
  // ...
}
```

- 类型位置照常 `ExcelJS.Row` / `ExcelJS.Worksheet`（走 `import type`），值位置一律经 `loadXxx()`
- Node 有模块缓存，无需自建缓存
- 命名导出解构取用：`const { GetObjectCommand } = loadS3();`（参考 `lib/file-storage.ts`）
- 双格式包（如 `sharp`）的 `typeof import('pkg')` 可能解析到 ESM 声明（default 导出）而 require 拿到
  CJS 可调用对象，需 `as unknown as typeof import('pkg')['default']` 匹配运行时形状
  （参考 `services/cms/cms-image.service.ts`）
- 参考实现：`lib/file-storage.ts`（7 个云 SDK）、`lib/sms-sender.ts`、`lib/report-external-db.ts`、
  `lib/telemetry.ts`（async 场景用动态 `import()`）、`services/ops/docker.service.ts`、
  `lib/lazy-html-sanitizer.ts`、`lib/lazy-cron-parser.ts`、`lib/ssh-loader.ts`、`bootstrap/error-alert-listener.ts`
- 动态导入本地模块（保留 `vi.mock` 拦截）：`await import('../../services/...')`；配置类 CJS 依赖用 `createRequire` 并缓存加载器
- 开发启动 `scripts/dev.mjs` 通过 esbuild 预打包本地源码并监听重建；`import.meta.url` 在开发打包时替换为源文件 URL（`openapi-warmup` 例外，指向构建目录），新增依赖路径逻辑必须沿用该约定
