# 权限与组织

本页描述 Zenith Admin 当前 IAM 实现：管理员认证、RBAC、动态菜单、数据权限、组织架构、账号安全、企业身份源、通讯录同步、租户与套餐。事实来源以 `packages\server\src\routes\identity`、`packages\server\src\services\identity`、`packages\shared\src\identity` 与 `packages\shared\src\seed\menus` 为准。

## 模块边界

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 共享契约 | `packages\shared\src\identity` | 用户、角色、菜单、部门、岗位、用户组、企业身份源、通讯录同步的类型、常量与 Zod schema |
| 数据模型 | `packages\server\src\db\schema\core.ts`、`auth.ts`、`identity-providers.ts`、`directory-sync.ts` | IAM 主表、授权关系表、账号安全表、企业身份源与通讯录同步表 |
| 服务层 | `packages\server\src\services\identity` | 认证、权限解析、组织管理、用户管理、企业身份源、通讯录同步、租户生命周期 |
| HTTP 路由 | `packages\server\src\routes\identity` | `/api/auth`、`/api/users`、`/api/roles` 等管理端 API |
| 前端页面 | `packages\web\src\pages\users`、`packages\web\src\pages\system` | 用户、组织、角色、菜单、租户、安全策略、身份源、同步源、在线会话等页面 |
| 种子 | `packages\shared\src\seed\menus\system.ts`、`settings.ts`、`identity.ts` | 系统目录/页面、操作权限绑定、内置角色/组织/用户等初始数据 |

个人资料与私有签名的操作、版本及证据规则见[个人中心与我的签名](./profile.md)。

## RBAC 与权限解析

### 数据模型

| 表 | 说明 |
| --- | --- |
| `users` | 管理端用户；用户名、昵称、邮箱、手机号、部门、租户、状态、偏好、收藏菜单、用户级数据权限、密码更新时间、最近登录时间 |
| `roles` | 角色；包含 `code`、`status`、`dataScope`、`tenantId` |
| `menus` | 目录 / 页面树；`type` 为 `directory`、`menu`。页面节点承载导航和读权限，目录只分组，不携带权限；`featureKey` 参与套餐/License 功能过滤 |
| `user_roles` | 用户直接角色 |
| `role_menus` | 角色页面访问授权 |
| `user_menus` | 用户直接页面访问授权 |
| `identity_access_request_menus` / `identity_access_grant_menus` | 权限申请的页面访问项 / 批准后的页面访问项 |
| `user_groups` | 用户组；`memberMode` 为 `static` 或 `dynamic`，动态组用 `memberRule` 计算成员 |
| `user_group_members` | 用户组成员物化表 |
| `user_group_roles` | 用户组绑定角色，组内成员自动继承角色权限 |
| `role_dept_scopes` | 角色自定义数据范围部门 |
| `user_dept_scopes` | 用户自定义数据范围部门 |

### 权限计算

`packages\server\src\lib\permissions.ts` 是权限解析入口：

1. 读取用户直接角色、用户直接页面、用户组继承角色、直接权限码和审批授权页面/权限。
2. 按角色、用户组、直接授权和审批授权分别计算来源。页面及其祖先都需要启用，并满足租户套餐范围。
3. 页面读权限按来源派生，沿用该来源的数据范围。独立授予的权限码单独存储。撤销一个页面来源只收回它派生的读权限。
4. 菜单按 `featureKey` 过滤，权限码按注册表所属功能过滤。核心页面和核心权限可用于任意套餐。
5. 接口门禁、导航和有效权限明细共用解析结果。数据范围只合并授予本次操作权限的来源。
6. Redis 缓存最长保留 300 秒，并在下一授权时间边界失效。Redis 不可用时从数据库解析。
7. 授权变更失效服务端权限缓存。在线会话收到权限变更事件后刷新导航、权限与相关授权选项。

平台超管判定必须同时满足角色 code 为 `super_admin` 且角色 `tenantId` 为 `null`，避免租户自建同名角色获得平台级权限。

### 页面与权限

菜单树由 `menus` 表持久化，初始项来自 `packages\shared\src\seed\menus`。当前 IAM 相关入口：

| 页面 | 路由 | 组件 | 主要权限码 |
| --- | --- | --- | --- |
| 用户管理 | `/system/users` | `users/UsersPage` | `system:user:list`、`system:user:create`、`system:user:update`、`system:user:delete`、`system:user:import`、`system:user:export`、`system:user:export-raw`、`system:user:assign` |
| 部门管理 | `/system/departments` | `system/departments/DepartmentsPage` | `system:department:list`、`system:department:create`、`system:department:update`、`system:department:delete` |
| 岗位管理 | `/system/positions` | `system/positions/PositionsPage` | `system:position:list`、`system:position:create`、`system:position:update`、`system:position:delete` |
| 菜单管理 | `/system/menus` | `system/menus/MenusPage` | `system:menu:list`、`system:menu:create`、`system:menu:update`、`system:menu:delete` |
| 用户组 | `/system/user-groups` | `system/user-groups/UserGroupsPage` | `system:user-groups:list`、`system:user-groups:create`、`system:user-groups:update`、`system:user-groups:delete`、`system:user-groups:assign` |
| 角色管理 | `/system/roles` | `system/roles/RolesPage` | `system:role:list`、`system:role:create`、`system:role:update`、`system:role:delete`、`system:role:assign` |
| 租户管理 | `/system/tenants` | `system/tenants/TenantsPage` | `system:tenant:list`、`system:tenant:create`、`system:tenant:update`、`system:tenant:delete` |
| 租户套餐 | `/system/tenant-packages` | `system/tenant-packages/TenantPackagesPage` | `system:tenant-package:list`、`system:tenant-package:create`、`system:tenant-package:update`、`system:tenant-package:delete`、`system:tenant-package:assign` |
| 身份安全 | `/system/identity-security` | `system/identity-security/IdentitySecurityPage` | 策略：`system:identity-security:manage`；风险查询：`system:login-risk:list` |
| 企业身份源 | `/system/identity-providers` | `system/identity-providers/IdentityProvidersPage` | `system:identity-provider:manage` |
| 通讯录同步源 | `/system/directory-sync/sources` | `system/directory-sync/DirectorySyncSourcesPage` | `system:dirsync-source:list`、`system:dirsync-source:create`、`system:dirsync-source:edit`、`system:dirsync-source:delete`、`system:dirsync-source:test`、`system:dirsync-source:preview`、`system:dirsync-source:run` |
| 通讯录同步记录 | `/system/directory-sync/logs` | `system/directory-sync/DirectorySyncLogsPage` | `system:dirsync-log:list`、`system:dirsync-log:detail`、`system:dirsync-log:retry` |
| 通讯录冲突处理 | `/system/directory-sync/conflicts` | `system/directory-sync/DirectorySyncConflictsPage` | `system:dirsync-conflict:list`、`system:dirsync-conflict:resolve`、`system:dirsync-conflict:ignore` |
| 在线用户 | `/system/sessions` | `system/sessions/OnlineSessionsPage` | `system:session:list`、`system:session:forceLogout` |

`GET /api/menus/user` 返回当前用户可见菜单。后台菜单管理的写操作在多租户模式下还经过 `platformAdminOnly`，即只有平台管理员可维护全局菜单。

### 页面与 API-only 权限

- **页面节点**：`type = menu`，`permission` 是页面最小读权限；页面授权自动携带该权限，页面读权限也可以单独授予形成 API-only。
- **目录节点**：`type = directory`，只做分组，不允许携带权限码。
- **操作权限**：只存在于各域 `permissions.ts` 注册表和权限目录；不生成菜单节点，也不在菜单管理中出现。
- **权限目录**：权限码由代码注册表和 `ALL_PERMISSIONS` 提供；没有页面的纯 API 权限省略 `menu`，只出现在权限目录。
- **页面读权限映射**：`packages/shared/src/seed/menus/page-permissions.ts` 的 `PAGE_READ_PERMISSION_BY_NAME` 声明页面 → 读权限；生成器写入页面节点。
- **授权入口**：角色、用户直授与权限申请共用页面和权限选项。角色和用户的选项按目标租户、委派范围与能力策略计算。目录负责分组，选择页面时读权限沿页面来源生效。

## 数据权限

`DataScope` 取值为：

| 值 | 含义 |
| --- | --- |
| `all` | 全部数据 |
| `custom` | 指定部门 |
| `dept_only` | 仅当前部门 |
| `dept` | 当前部门及子部门 |
| `self` | 仅本人 |

`packages\server\src\lib\data-scope.ts` 计算有效数据范围：

- 角色数据权限、用户直接数据权限、用户组继承角色数据权限合并，按最宽松原则生效。
- 平台超管或任一有效范围为 `all` 时不追加过滤条件。
- `dept` 会递归包含当前部门及子部门；用户无部门时降级为 `self`。
- `custom` 合并 `role_dept_scopes` 与 `user_dept_scopes`；无指定部门时降级为 `self`。
- `self` 依赖调用方传入 `ownerColumn`，用户列表用 `users.id` 作为本人字段。

用户管理列表、详情、批量状态、删除、重置密码、授权等入口都会校验目标用户处于当前操作者的租户与数据权限范围内，避免越权 IDOR。删除、禁用、重置密码对内置 `admin` 账号有保护；删除/禁用用户会尽力吊销其在线会话。

## 认证与账号安全

### 登录链路

`/api/auth/login` 支持用户名或手机号登录，可携带 `tenantCode`、验证码、设备指纹与“记住设备”参数。登录成功后签发：

- Access Token：JWT，默认有效期 2 小时，包含 `userId`、`username`、`roles`、`tenantId`、`jti`。
- Refresh Token：JWT，默认有效期 30 天，`type = refresh`，用于刷新 access token 和账号切换。
- 在线会话：由 `session-manager` 记录 tokenId、用户、租户、IP、归属地、浏览器、OS、登录与活跃时间。

`/api/auth/refresh` 一次性消费 Redis 中的 refresh 授权，重新校验用户状态、租户状态与租户到期时间后**轮换**签发新 `jti` 的 access token 与 refresh token（旧 `jti` 立即吊销，在线会话迁移到新 `jti`）。登出、强制下线、修改 / 重置密码都会撤销 refresh 授权，未过期的 refresh token 随之失效；客户端须用响应中的新 refresh token 覆盖本地保存。

### 登录图形验证码

管理后台与移动审批登录使用同一套自研图形验证码（不依赖第三方服务），由全局开关与失败防线共同控制：

- 运行时设置模块 `auth`（平台作用域，管理页「系统设置 → 登录与注册」）：
  - `captchaEnabled`：登录验证码总开关，默认 `false`；
  - `captchaProvider`：`math`（算术验证码，默认）或 `slider`（滑动拼图）；
  - `captchaComplexity`：`low` / `medium` / `high`，同时作用于算术题干扰强度与滑块拼图尺寸/容错/干扰强度。
- `GET /api/auth/captcha`（`lib/captcha.ts`，受 `captchaRateLimit` 限流，`Cache-Control: no-store`）按配置返回 `{ enabled, provider, captchaId, svg, slider }`：
  - `math`：`svg-captcha` 算术表达式 SVG；
  - `slider`：服务端使用 `sharp` 生成带缺口背景图与拼图块（PNG data URL），同时返回画布尺寸、拼图块尺寸与纵向位置；正确横向偏移 `targetX` 和容错像素只存在 Redis；
  - 关闭时返回 `enabled: false`，其余挑战字段为空。
- `POST /api/auth/captcha/verify`（受 `captchaRateLimit` 限流，`Cache-Control: no-store`）用于滑块松手预校验：一次性消费挑战，校验通过签发绑定 `captchaId` 的 5 分钟一次性登录凭证（`captcha:proof:{token}`，登录时 `GETDEL` 消费）；校验失败返回新挑战与错误文案，前端立即回弹滑块并刷新拼图。
- 验证码挑战（答案或滑块目标位置/容错/签发时间）序列化后存 Redis `{keyPrefix}captcha:{captchaId}`，TTL 5 分钟；校验统一使用 `GETDEL` 一次性消费，算术题忽略大小写与首尾空格，滑块校验偏移误差并拒绝过短耗时；缺失、损坏、过期或 Redis 异常均 fail-closed。
- 登录请求携带 `captchaId` + `captchaCode`（算术题）、`captchaOffset` / `captchaDurationMs`（滑块直接提交兜底）或 `captchaToken`（滑块预校验凭证）；全局开启时在账号/租户校验前校验，失败返回 400。
- 管理后台、移动审批与会员密码登录共用 `SliderCaptcha` 组件：拖拽时手柄与拼图块实时跟随指针（无过渡延迟），松手自动触发预校验；通过后显示绿色成功态并锁定，点击登录提交一次性凭证；失败时回到起点、刷新验证码并展示错误提示；键盘用方向键调整，`Enter` / 空格触发校验。移动审批会与管理端一样预加载 `/api/auth/captcha`。
- 会员密码登录没有全局开关，仅在失败防线命中时返回验证码挑战；会员短信验证码登录不受影响。失败防护挑战同样按 `auth.captchaProvider` 返回对应验证码类型。具体阈值与治理见[登录失败防护](#登录失败防护不锁定账号)。

### 会话存储与吊销原因

会话由 `jti` 标识，Redis 中对应四类 key（`lib/redis-session-store.ts`，管理员 / 会员各自实例化）：`session:{jti}` 在线会话（滑动 TTL 8h）、`refresh:{jti}` refresh 授权（30d）、`blacklist:{jti}` 吊销标记（2h，与 access token 同寿命）、`user-sessions:{userId}` 该用户全部在线 `jti` 的 SET 索引。登录期并发限制、我的设备、改密 / 按用户强退都按索引 O(k) 取会话，不再全量 SCAN；索引成员随会话过期自然失效并在读取时懒清理，`touch` 回写与 api 角色启动时的一次 SCAN 会把索引外的会话补挂进来。

吊销标记的值就是**吊销原因**（`SESSION_REVOKE_REASONS`：`concurrent-login` 被挤下线 / `password-changed` 改密 / `force-logout` 管理员强退 / `logout` 登出 / `rotated` 续签轮换）。认证中间件与 `/api/auth/refresh` 命中标记时返回 401，响应体除文案外带机读 `reason`，前端登录页据此展示精确提示；WS 断开时也不丢信息。

### 会话并发限制

策略 `identitySecurity.session`（租户级）：`maxSessions` 同时在线上限（0 不限，1 = 单用户登录）、`scope` 全部终端合计 / 按终端类型分别计算、`exceedAction` 挤掉最早登录的会话 / 拒绝新登录。实现：`services/identity/session-policy.service.ts`。

- **终端类型**：前端各入口经请求头 `X-Zenith-Client` 自报 `web`（浏览器后台）/ `mobile`（移动审批）/ `desktop`（Electron，同一份后台产物按预加载桥接判定），服务端只接受枚举值、缺省按 `web`，写入会话 `client` 字段——在线用户列表「终端」列与筛选、我的设备图标、`per-client` 分组都取自它；它不参与鉴权。
- **操作系统口径**：Win11 的 UA 冻结为 `Windows NT 10.0`，纯 UA 解析只能判到 Windows 10。展示列（登录日志 / 会话 / 操作日志的 OS）优先级为：CH 实时解析（`Sec-CH-UA-Platform-Version` ≥ 13，新鲜且浏览器断言，页面 JS 伪造不了）＞ 登录时服务端签发的 JWT OS 断言（自报优先、缺项回退 UA，随令牌轮换更新；仅 UA 冻结歧义时兜底，Unknown 不进令牌）＞ 纯 UA 解析。原始 UA 另存（登录日志 `userAgent` / 操作日志 `userAgent` 列），自报与断言仅展示、不做风控依据；refresh 轮换与租户切换沿用原会话终端信息，不重解析。逐请求自定义头（如 `X-Zenith-Os`）不被采纳：页面 JS 可任意设置，而它独有的信息窗口为零（能算出 Win11 的 Chromium 必然也回 CH 头）。
- **执行点唯一**：所有登录路径（密码 / MFA 完成 / 企业 SSO / 第三方 OAuth）都经 `completeLoginWithMfa()` → `finalizeLogin()`。`finalizeLogin` 先注册新会话再执行 `enforceSessionLimit()`——挤人失败不影响本次登录，用户永不处于 0 个会话；两台设备同秒登录各自「保留自己、挤最早的」，最终一致，不需要分布式锁。refresh 轮换与切换租户视角是**会话迁移**（新 `jti` 继承旧会话的终端与登录时间），不触发限制；模拟登录会话是操作者的会话（`impersonatorId` 非空），既不计数也不会被挤。
- **挤掉最早的（默认）**：手里有密码的人比一个不知在哪的旧会话更可能是本人，也不会被僵尸会话锁死。被挤会话按 `concurrent-login` 吊销（access 立即失效、refresh 换不出新 token），收到带新登录信息（终端 / IP / 归属地 / 浏览器 / 时间）的 `session:force-logout` 后连接关闭；前端弹出「已在其他设备登录」通知并落到登录页常驻横幅（预填账号、可直达找回密码）。登录日志：新登录一行 message 附「挤掉 N 个会话」，每个被挤会话一行 `eventType = kicked`（记录新登录的终端 / IP），用户在个人中心「登录记录」自己能看到。
- **拒绝新登录**：与 MFA 挑战同构。凭据校验**通过后**（避免未认证探测账号在线状态）、MFA 之前判定名额：已满则不签发 token，返回 `{ sessionConflict: true, ticket, maxSessions, sessions }`（占用者只含终端 / IP / 归属地 / 浏览器 / 时间，不含 `tokenId`），票据 5 分钟一次性（GETDEL），冻结了原登录上下文（用户 / 终端 / IP / UA / 设备信息 / 日志文案）。登录页弹层展示占用设备，用户确认「下线其他设备并登录」→ `POST /api/auth/session-conflict/resolve` 凭票据继续原流程（可能再转入 MFA，挑战里带 `evictOthers` 记忆），签发后全部挤掉；不必重输密码。企业 SSO / OAuth 回调页拿到冲突结果时与 MFA 挑战一样经 `location.state` 交回登录页处理。
- **用户可见**：`session` 字段对登录用户可见（`/api/settings/me`），「我的设备」在策略开启时说明当前规则；身份安全页保存前实时预览生效行为（文案 `formatSessionPolicyHint` 前后端同源）。

### 登录失败防护（不锁定账号）

登录失败按**账号 × 来源 IP** 计数（`lib/login-challenge-guard.ts`，管理员键前缀 `login_*`、会员 `member:login_*`），达到 `loginChallenge` 阈值后要求**验证码**而不是锁定账号：

- **单来源超阈值**：只让失败的那个来源过验证码（响应与 MFA 挑战同构：200 + `{ captchaRequired: true, provider, captchaId, svg, slider, message }`，客户端展示对应验证码后带 `captchaId` 及 `captchaCode`、`captchaOffset` / `captchaDurationMs` 或预校验换取的一次性 `captchaToken` 重新提交），真正的用户从自己的出口登录不受影响。
- **多来源超阈值**：窗口内失败来源 IP 数达到 `sourceLimit`（疑似分布式猜解）时整个账号都需验证码，但凭**正确密码 + 验证码**始终能登录——攻击者无法用他人的用户名把真正的用户关在门外。
- **永不锁定**：不再写 `login_lock` 类键，也不存在 423「账号已被锁定」；所有状态带窗口 TTL，窗口内不再失败即自动恢复。
- **企业 LDAP 例外**：该路径没有验证码环节，只对失败的那个来源做节流（429），目录账号不受其它来源影响。
- **治理入口**：用户列表对处于防护中的账号显示「需验证码」标记，管理员可用行操作的「清除登录验证码要求」（`POST /api/users/{id}/unlock`）清掉全部来源的计数与要求。
- **验证码存储**：`lib/captcha.ts` 将算术题答案或滑块目标位置/容错以 JSON 存 Redis（5 分钟 TTL，`GETDEL` 一次性消费），多 api 节点任一节点都能校验；到期的键由 TTL 自然消失。
- **突增告警**：窗口内失败来源 IP 数或账号失败总量达到 `loginChallenge.alert` 阈值时，立即通知安全管理员（`identity.login.burst_alert`，接收人 = 身份安全策略管理员 / 登录风险查看者 / 平台超管）。判定与去重都在守卫里完成——`login_failures:{账号}` 记账号级失败总量，`login_burst:{账号}:{原因}` 用 `SET NX` 抢占，因此**同一账号同一原因每个窗口只告警一次**，攻击进行中就能在站内信 / 邮件看到；管理员清除防护状态（`POST /api/users/{id}/unlock`）后，同一窗口内再次触发仍会告警。会员登录同源（深链指向会员登录日志），阈值同样按租户生效。

### 多账号切换

前端账号切换器实现位于 `packages\web\src\lib\account-store.ts` 与 `AuthProvider.tsx`：

- 活跃账号凭证仍存放在 `TOKEN_KEY` / `REFRESH_TOKEN_KEY`。
- 停靠账号只保存资料快照与 refresh token，不保存 access token。
- 最多同时保留 `MAX_STORED_ACCOUNTS` 个账号，活跃账号占 1 个席位；停靠区按最近使用淘汰。
- 登录页支持 `?add_account=1` 添加账号模式：保留当前登录，成功后停靠原账号并切到新账号。
- 切换账号时通过 `/api/auth/refresh` 换发 access token 与新的 refresh token（旧 refresh token 随即失效），随后清理账号级本地状态并整页重载；跨标签页通过 `ACCOUNT_SWITCH_BROADCAST_KEY` 广播刷新。
- 退出当前账号会优先切到最近使用的停靠账号；注销停靠账号或退出全部账号会调用免登录接口 `POST /api/auth/logout-by-refresh` 注销对应 refresh token 会话。

### 模拟登录

持有 `system:user:impersonate` 的管理员可从用户管理行操作以目标用户身份进入系统排障（实现：`services/identity/impersonation.service.ts`、`lib/impersonation-guard.ts`、前端 `lib/impersonation-store.ts` 与 `AuthProvider.tsx`）。它不是第二个账号切换器，而是服务端签发的派生会话：

- `POST /api/impersonation/start`：校验策略开关、操作者本人密码（返回 400 而非 401，避免前端误判登录态失效）、目标在操作者租户可见范围内且非自己 / 非平台超管 / 可登录；写入 `impersonation_sessions` 后以**目标用户**的 `userId / roles / tenantId` 签发短时 access token（时长 ≤ `impersonation.maxMinutes`，上限 120 分钟），令牌带 `impersonation = { id, byUserId, byUsername, readOnly }` 声明，**不签发 refresh token、不可续签**；同时注册在线会话（带 `impersonatorId`）、写 `impersonate` 登录日志、按策略向目标用户 `notify('identity.impersonation.started')`。
- 鉴权中间件对带模拟声明的令牌额外校验：操作者账号仍可用、记录未结束且 `tokenId` 匹配（Redis 黑名单丢失也不会复活）；`impersonationWriteDenial` 在 `authMiddleware` 层拒绝写请求——只读模式拒绝全部写（结束模拟与退出除外），可操作模式仍禁止改密 / 资料 / MFA / 可信设备 / API Token / 租户视角 / 嵌套模拟，并拒绝覆盖被模拟用户的偏好与收藏菜单。
- 审计：`guard` 写操作日志时记录 `impersonatorId / impersonatorName`，操作日志列表可按 `impersonated` 筛选；`POST /api/impersonation/end`（模拟会话自身）、`POST /api/impersonation/records/{id}/end`（`system:impersonation:forceEnd`，吊销 jti 并推送 `session:force-logout`）分别写 `manual` / `forced` 结束原因，到期记录在列表读取时补写 `expired`；`GET /api/impersonation/records`（`system:impersonation:list`）按租户可见范围列出。
- 前端：进入模拟时把操作者快照停靠到账号切换器（复用其 refresh token），本地只保留目标 access token 与 `IMPERSONATION_STORE_KEY` 标记，因此模拟身份不会被停靠、也无法再切换 / 添加账号；顶部常驻横幅显示目标 / 模式 / 倒计时 / 操作人并提供「结束模拟」，水印强制为「模拟登录 操作者 → 目标」。结束、倒计时归零、令牌 401、被强制结束（WS 踢出）四条路径都收口到「用停靠的操作者 refresh token 换发会话并整页重载」，操作者凭证失效时才回登录页。

### 安全策略

身份安全策略是运行时设置模块 `identitySecurity`（**租户作用域**：租户可覆盖平台值，未覆盖时继承；读写 `GET/PUT /api/settings/identity-security`，权限 `system:identity-security:manage`，管理页 `/system/identity-security`；机制见[运行时设置](../backend/settings.md)）：

| 字段 | 语义 |
| --- | --- |
| `password.minLength` | 密码最小长度，默认 6 |
| `password.requireUppercase` | 是否要求大写字母 |
| `password.requireSpecialChar` | 是否要求特殊字符 |
| `password.expiryEnabled` / `password.expiryDays` | 密码过期强制修改 |
| `loginChallenge.maxAttemptsPerSource` | 单来源失败阈值：同一账号 + 同一 IP 的失败次数，达到后该来源登录需先过验证码（默认 30） |
| `loginChallenge.sourceLimit` | 多来源失败阈值：窗口内失败来源 IP 数，达到后该账号所有来源都需验证码（默认 5） |
| `loginChallenge.windowMinutes` | 计数窗口与验证码要求的持续时长（默认 30） |
| `loginChallenge.alert.enabled` | 是否在登录失败突增时通知安全管理员（默认开） |
| `loginChallenge.alert.sourceThreshold` | 多来源告警阈值：窗口内失败来源 IP 数达到即告警一次（默认 3） |
| `loginChallenge.alert.failureThreshold` | 失败总量告警阈值：窗口内同一账号失败总次数达到即告警一次（默认 60） |
| `session.maxSessions` | 同时在线上限：0 不限制、1 仅一处登录、N 最多 N 处；模拟登录会话不计入 |
| `session.scope` | 并发统计范围：`global` 全部终端合计 / `per-client` 网页、移动审批、桌面端各算一份 |
| `session.exceedAction` | 超限处理：`kick-oldest` 新登录挤掉最早的会话 / `reject-new` 拒绝新登录（登录页可选择下线其它设备） |
| `mfa.enabled` / `mfa.mode` | MFA 总开关与模式：`off`、`optional`、`required`；`required` 对未绑定因子用户在登录时返回 `enrollmentRequired` 挑战，完成 TOTP 绑定后登录 |
| `mfa.rememberDeviceDays` | 可信设备免 MFA 天数 |
| `risk.enabled` / `risk.newDeviceAction` | 新设备风险策略；动作支持 `allow`、`challenge` |
| `impersonation.enabled` | 是否允许模拟登录（关闭后持有权限的管理员也无法发起） |
| `impersonation.maxMinutes` | 单次模拟时长上限（分钟，≤ 120），到期自动失效不可续期 |
| `impersonation.allowWrite` | 是否允许可操作模式（默认开启）；关闭时只能只读模拟 |
| `impersonation.notifyTarget` | 开始模拟时是否通知被模拟用户 |

密码规则（`password`）是匿名可见字段：登录 / 注册 / 改密页通过 `GET /api/settings/public` 与 `/api/settings/me` 读取并做前端提示。模拟登录参数（`impersonation`）与会话并发策略（`session`）对登录用户可见（`/api/settings/me`），分别供发起弹窗读取时长上限与模式开关、供「我的设备」说明当前规则。

MFA 当前落库类型包括 `totp`、`passkey`、`recovery_code`，接口实现覆盖 TOTP 绑定、确认、停用与登录验证。强制 MFA 下未绑定因子的用户登录返回 `mfaRequired + enrollmentRequired` 挑战，通过 `POST /api/auth/mfa/enrollment/setup` 获取 TOTP 密钥与 `otpauth` 地址，再用 `POST /api/auth/mfa/verify` 输入动态码完成绑定并登录。新设备触发挑战时写入 `login_risk_events`，风险等级为 `low`、`medium`、`high`，动作是 `allow`、`challenge`、`block`。

风险事件查询独立要求 `system:login-risk:list`，管理策略权限不隐含读取权限。租户用户只查看自身租户事件，普通平台用户只查看平台事件；平台超管全局视角可跨租户查看，切换租户视角后只查看该租户。事件归属在登录时按账号的真实租户写入，日志不继承平台记录。列表及总数使用同一 SQL 租户与关键字条件，按 `createdAt DESC, id DESC` 稳定排序并在数据库分页；索引覆盖租户和全局两种时间查询。

### 个人安全与审计接口

| 能力 | API |
| --- | --- |
| 个人资料/密码 | `GET /api/auth/me`、`PUT /api/auth/profile`、`PUT /api/auth/password`、`POST /api/auth/verify-password` |
| 登录与操作记录 | `GET /api/auth/my-login-logs`、`GET /api/auth/my-operation-logs` |
| 在线会话 | `GET /api/auth/my-sessions`、`DELETE /api/auth/my-sessions/others`、`DELETE /api/auth/my-sessions/{tokenId}` |
| 偏好与收藏菜单 | `GET/PUT /api/auth/preferences`、`GET/PUT /api/auth/favorite-menus` |
| MFA 与可信设备 | `GET /api/auth/mfa/factors`、`POST /api/auth/mfa/totp/setup`、`POST /api/auth/mfa/totp/verify`、`POST /api/auth/mfa/enrollment/setup`、`DELETE /api/auth/mfa/factors/{id}`、`GET /api/auth/trusted-devices`、`DELETE /api/auth/trusted-devices/{id}` |
| 个人 API Token | `GET /api/api-tokens`、`POST /api/api-tokens`、`DELETE /api/api-tokens/{id}`；完整 token 仅创建时返回，库中存 `token_hash` 与 `token_prefix` |

## 企业身份源与 OAuth

### OAuth 账号绑定

支持的第三方 OAuth provider 来自 `OAUTH_PROVIDERS`：`github`、`dingtalk`、`wechat_work`、`feishu`。

| 表 | 说明 |
| --- | --- |
| `oauth_configs` | provider、clientId、clientSecret、agentId、corpId、enabled、autoLinkByEmail |
| `user_oauth_accounts` | 用户与第三方账号绑定，唯一键为 `provider + openId` |

管理配置接口：`GET /api/oauth-config`、`PUT /api/oauth-config/{provider}`（多租户模式下仅平台管理员；它是平台级全局配置，登录时没有租户上下文）。个人 OAuth 接口：`GET /api/auth/oauth/providers`（公开，已启用的 provider 列表）、`GET /api/auth/oauth/accounts`、`GET /api/auth/oauth/{provider}`（登录授权链接）、`GET /api/auth/oauth/{provider}/bind`（绑定授权链接，需登录）、`POST /api/auth/oauth/{provider}/callback`、`POST /api/auth/oauth/bind`、`DELETE /api/auth/oauth/unbind/{provider}`。

安全边界：

- **`state` 双侧校验**：授权链接里的 `state` 由服务端签发并存入 Redis（10 分钟、单次消费，记录 provider / 意图 / 发起用户），前端在跳转前暂存于 sessionStorage；回调时 URL 里的 `state` 必须与暂存值一致，再由服务端消费比对。攻击者拿到合法 state 也无法让受害者浏览器完成登录（登录 CSRF），登录意图的 state 不能用于绑定，绑定意图的 state 只能由发起者本人完成。
- **绑定不替换会话**：个人中心「绑定」走独立的 bind 意图，回调经 `POST /api/auth/oauth/bind` 关联到当前登录用户，不会登录成第三方身份对应的其他账号。
- **不做隐式关联**：未绑定的第三方身份默认返回 `needBind`，需先用密码登录再在个人中心绑定。只有 provider 配置显式开启 `autoLinkByEmail`，且 provider 断言邮箱已验证（GitHub 取 `/user/emails` 的 `verified`，企业提供方以通讯录为准）、邮箱全库唯一命中、账号启用、且不持有平台超管角色，才会在登录时自动关联。
- **复用 MFA 决策**：第三方登录与密码登录、企业 SSO 共用 `completeLoginWithMfa`（MFA 策略 / 新设备风控 / 密码过期 / 会话并发 / 登录日志）；命中时返回 `mfaRequired` 挑战，强制 MFA 下未绑定因子同时返回 `enrollmentRequired`，通过 `POST /api/auth/mfa/enrollment/setup` 绑定因子后经 `POST /api/auth/mfa/verify` 完成登录。

### 企业身份源

企业身份源类型为 `oidc`、`saml`、`ldap`、`ad`，配置保存在 `tenant_identity_providers`，外部身份与本地用户绑定在 `user_identity_accounts`。核心字段包括 OIDC Issuer/授权/token/userinfo/JWKS 端点、SAML SSO URL/Entity ID/证书、LDAP URL/Base DN/Bind DN/搜索过滤器/同步过滤器、属性映射（缺省时由服务端按身份源类型补默认值）、JIT 开关、按邮箱自动关联开关（`autoLinkByEmail`）与默认角色。OIDC 授权强制 PKCE S256 + nonce，回调使用 JWKS 校验 `id_token` 签名、`iss`、`aud`、`exp`/`nbf` 与 `nonce` 并核对 UserInfo 的 `sub`；端点不完整时按 Issuer 拉取 `.well-known/openid-configuration` 自动发现并缓存 5 分钟（显式填写的端点优先）；LDAP `ldaps://` 直接 TLS、`ldap://` 为明文连接并在开启 StartTLS 时升级，`ldapSkipTlsVerify` 分别作用于 TLS 校验。

安全边界（服务端强制，前端仅做展示裁剪）：

- **归属由调用者决定**：`tenantId` 只有平台管理员可以指定（`null` 为平台级）；租户管理员创建 / 更新的身份源与同步源一律落到自身租户，显式传入其他归属返回 403。列表、详情、更新、删除、测试连接、目录搜索、同步与 SAML Metadata 导入导出全部按调用者租户作用域过滤，越界返回 404。
- **默认角色不变式**：保存时校验默认角色归属目标租户且调用者可见；任何自动建号路径（SSO JIT、身份源同步、SCIM、通讯录同步）**永不授予平台保留角色**（`super_admin`），建号时再过滤一次已删除 / 禁用 / 越界 / 保留的角色。平台超管只能由平台管理员手动分配。
- **不做隐式账号关联**：外部身份不按用户名匹配本地账号。只有身份源显式开启 `autoLinkByEmail`，且邮箱在身份源租户内唯一命中、账号启用、OIDC 断言 `email_verified`，才会在登录时关联既有账号；持有平台超管角色的账号在任何自动路径（登录关联、管理员同步、SCIM、通讯录同步）中都不会被关联或接管。未命中且未开启 JIT 时返回 403，需管理员先同步或绑定。邮箱统一小写比较；邮箱已存在但不可关联（未开启 `autoLinkByEmail`、未验证、账号禁用、平台超管或多命中）时登录直接返回 403，不会回退 JIT 创建重复邮箱账号；JIT 建号前预检用户名 / 邮箱冲突并返回 409，平台级（`tenant_id IS NULL`）与租户内账号均受唯一约束保护。
- **同步覆盖邮箱受控**：管理员触发的目录同步允许按邮箱关联既有账号，但只有开启 `autoLinkByEmail` 的身份源才会用目录邮箱覆盖本地邮箱（邮箱是找回密码的凭证通道）。
- **SSO 复用 MFA 决策**：LDAP / OIDC / SAML 登录在签发 token 前执行与密码登录相同的 `completeLoginWithMfa`（MFA 策略、新设备风控、密码过期、会话并发与登录日志）。命中时返回 `mfaRequired` 挑战（SAML 通过一次性票据带回前端）；强制 MFA 下未绑定因子的用户同时返回 `enrollmentRequired`，通过 `POST /api/auth/mfa/enrollment/setup` 获取绑定密钥与 `otpauth` 地址，再用 `POST /api/auth/mfa/verify` 完成绑定并登录。
- **登录状态绑定浏览器与安全回跳**：OIDC `state` / SAML RelayState 在跳转前写入当前标签页 `sessionStorage`，企业回调页校验一致后才兑换，且 SAML 回调 URL 带回 `state` 供比对；登录后回跳地址仅接受站内相对路径（服务端授权链接与 LDAP 登录入参、前端登录 / 回调页均校验）。
- **结构化认证审计**：登录日志 `login_logs` 记录 `auth_protocol`（`password` / `oidc` / `saml` / `ldap` / `ad` / `oauth`）、`identity_provider_id`、`identity_provider_name`（登录时快照）、`external_subject` 与 `idp_session_index`（OIDC `sid` / SAML SessionIndex）。字段随登录上下文穿透 MFA 挑战与会话冲突票据，最终签发时落日志；登录日志列表支持按 `authProtocol` 筛选并在详情中展示。
- **SAML Metadata 导入导出与证书轮换**：`GET /api/identity-providers/{id}/saml/metadata` 生成 SP Metadata（Entity ID、ACS URL、`WantAssertionsSigned="true"`），便于登记到 IdP；`POST /api/identity-providers/{id}/saml/metadata/import` 接受 `metadataXml` 或 `metadataUrl` 二选一，解析 `EntityID`、`SingleSignOnService`（优先 HTTP-Redirect）与签名 `X509Certificate`，校验后覆盖 Issuer / SSO URL / 签名证书。XML 仅接受签名用途（或未声明用途）的证书并拒绝 DOCTYPE，大小上限 200KB；`samlCertificate` 支持保存多张 PEM，登录验签与连接测试按全部证书尝试，导入包含新旧证书的 Metadata 可在 IdP 轮换过渡期同时信任两张证书，轮换完成后再导入新 Metadata 收敛。导入接口受管理权限与租户作用域限制，写入审计并保留导入前快照。

身份源发现、OIDC/SAML 授权链接与 LDAP/AD 登录使用同一个 `tenantCode`。空编码选择平台身份源。回调从服务端登录状态中读取身份源 ID 和租户 ID，并重新检查两者的归属与状态。登录、续签、个人资料和模拟登录读取账号实际租户内的角色。

除作为 SP 对接外部 IdP 外，Zenith 也作为 OIDC Provider 与 SAML 2.0 IdP 对外提供单点登录（OIDC Discovery/JWKS/ID Token/UserInfo、RP-Initiated/Back-Channel Logout、SAML Metadata/SSO/SLO），接入规范见 [OIDC Provider 与 SAML IdP](../open-platform/sso-provider.md)。

管理端接口：

- `GET /api/identity-providers`、`GET /api/identity-providers/{id}`
- `POST /api/identity-providers`、`PUT /api/identity-providers/{id}`、`DELETE /api/identity-providers/{id}`
- `POST /api/identity-providers/{id}/test`（LDAP/AD 目录连通、OIDC Discovery + JWKS 拉取、SAML 配置与全部签名证书有效期校验并报告最早到期时间）
- `GET /api/identity-providers/{id}/ldap/users`
- `POST /api/identity-providers/{id}/sync`
- `GET /api/identity-providers/{id}/saml/metadata`（导出 SP Metadata）
- `POST /api/identity-providers/{id}/saml/metadata/import`（从 XML / URL 导入 IdP Metadata）

登录端接口：

- `GET /api/auth/enterprise/providers`
- `GET /api/auth/enterprise/{id}`
- `POST /api/auth/enterprise/callback`
- `POST /api/auth/enterprise/ldap/login`
- `POST /api/auth/enterprise/saml/acs`
- `POST /api/auth/enterprise/saml/exchange`

## 通讯录同步

通讯录同步支持 `ldap`、`dingtalk`、`wechat_work`、`feishu`、`scim` 五类源：

- 拉取型：`ldap`、`dingtalk`、`wechat_work`、`feishu`，支持手动、定时、预览差异与连接测试。
- 回调型：`dingtalk`、`wechat_work`、`feishu`，公开回调路径为 `/api/directory-sync/callbacks/{key}`，通过源配置中的 token/AES key 校验。
- 推送型：`scim`，路径为 `/api/directory-sync/scim/{key}/v2/...`，实现 `ServiceProviderConfig` 与 `Users` 的查询、创建、更新、Patch、删除。

LDAP/AD 同步以同步源记录的租户匹配身份源。连接测试、预览、手动同步和定时同步加载同租户且启用的身份源。

同步源表 `directory_sync_sources` 记录匹配键、字段映射、范围配置、冲突策略、生命周期策略、是否同步部门、Cron、熔断阈值、回调随机路径段与最近同步状态。同步运行写 `directory_sync_runs` 与 `directory_sync_run_items`，冲突进入 `directory_sync_conflicts`，外部用户/部门与本地对象的绑定分别写 `directory_sync_user_links`、`directory_sync_dept_links`。

冲突策略：`source`（源覆盖本地）、`local`（保留本地）、`suspend`（挂起人工裁决）。运行状态：`running`、`success`、`partial`、`failed`、`aborted`。运行明细动作：`create`、`update`、`link`、`disable`、`skip`、`conflict`、`fail`。

## 组织对象

| 对象 | 表 | 能力 |
| --- | --- | --- |
| 部门 | `departments` | 树形结构，含负责人、电话、邮箱、排序、状态、租户；编码在租户内唯一 |
| 岗位 | `positions` | 分页/全量查询、CRUD、批量删除、成员读取与全量覆盖；编码在租户内唯一 |
| 用户组 | `user_groups` | 静态成员或动态规则成员；绑定角色后成员继承权限；支持规则预览与手动同步动态成员 |
| 租户 | `tenants` | 租户资料、状态、过期时间、最大用户数、套餐绑定、统计 |
| 租户套餐 | `tenant_packages`、`tenant_package_features` | 功能集合与配额；租户绑定套餐后影响菜单/权限解析 |

## 用户管理

用户管理接口统一在 `/api/users`：

| 方法 | 路径 | 说明 | 权限 |
| --- | --- | --- | --- |
| GET | `/api/users` | 分页列表，支持关键字、手机号、部门、状态、时间范围；按租户与数据权限过滤并做脱敏 | `system:user:list` |
| GET | `/api/users/all` | 下拉全量用户；与列表同口径过滤 | `system:user:list` |
| GET | `/api/users/alert-recipients` | 告警接收人下拉，返回是否有邮箱而不回传邮箱原文 | `alert:rule:create` 或 `alert:rule:update` |
| POST | `/api/users` | 创建用户，校验密码策略、部门、角色、岗位与租户席位 | `system:user:create` |
| PUT | `/api/users/{id}` | 更新用户基本资料、部门、角色、岗位 | `system:user:update` |
| DELETE | `/api/users/{id}`、`DELETE /api/users/batch` | 删除用户并吊销会话 | `system:user:delete` |
| PUT | `/api/users/{id}/password`、`PUT /api/users/batch-password` | 重置用户密码，校验密码策略 | `system:user:update` |
| PUT | `/api/users/batch-status` | 批量启用/禁用；禁用会吊销会话 | `system:user:update` |
| POST | `/api/users/{id}/unlock` | 清除登录验证码要求 | `system:user:update` |
| GET/POST | `/api/users/import-template`、`/api/users/import` | 下载 Excel 模板、导入用户 | `system:user:import` |
| GET/PUT | `/api/users/{id}/roles` | 分配用户角色 | `system:user:assign` |
| GET/PUT | `/api/users/{id}/menus` | 分配用户直接菜单权限 | `system:user:assign` |
| GET/PUT | `/api/users/{id}/data-permission` | 分配用户级数据权限与部门范围 | `system:user:assign` |
| GET | `/api/users/{id}/effective-permissions` | 查看用户最终有效权限 | `system:user:assign` |

用户导出接入统一导出中心，导出权限为 `system:user:export`，导出敏感明文字段需额外具备 `system:user:export-raw`。

行操作「登录与操作记录」以一个抽屉展示该用户的登录记录与操作记录两个 tab，内容与个人中心「登录记录 / 操作记录」是同一份面板，只把作用域从「本人」换成目标 `userId`（服务端按 `userId` 精确筛选，见[操作日志与变更记录](../backend/audit-log-changes.md)）。两个 tab 各自受 `system:log:login` / `system:log:operation` 门控，只渲染有权限的那个，未激活的 tab 不发请求。

## API 一览

| 根路径 | 主要能力 |
| --- | --- |
| `/api/auth` | 验证码、登录、注册、刷新、登出、按 refresh token 登出、MFA 验证、会话冲突票据兑换、个人资料、密码、MFA、可信设备、个人日志、个人会话、租户视角、偏好、收藏菜单 |
| `/api/users` | 用户列表、详情、创建、更新、删除、批量删除、批量状态、密码重置、解锁、导入、导入模板、授权、数据权限、有效权限 |
| `/api/roles` | 角色全量/分页/详情、创建、更新、删除、分配菜单、读取/设置角色用户 |
| `/api/menus` | 当前用户菜单、管理菜单树、平铺菜单、详情、创建、更新、删除 |
| `/api/menus/paths` | 全部启用页面路径（任意登录用户可读，用于 403/404 判别） |
| `/api/api-catalog/permissions` | 权限目录：权限码、形态、页面绑定与 API-only 权限 |
| `/api/departments` | 部门树、平铺列表、详情、创建、更新、删除 |
| `/api/positions` | 岗位全量/分页/详情、创建、更新、批量删除、成员读取与设置 |
| `/api/user-groups` | 用户组全量/分页/详情、创建、更新、批量删除、成员维护、角色绑定、动态规则预览与同步 |
| `/api/tenants` | 租户分页/全量/详情、创建、更新、删除、统计 |
| `/api/tenant-packages` | 套餐分页/全量/详情、创建、更新、分配功能、删除 |
| `/api/identity-security` | 登录风险事件（策略经 `/api/settings/identity-security` 读写） |
| `/api/identity-providers` | 企业身份源 CRUD、连接测试、目录用户搜索、目录用户同步、SAML SP Metadata 导出与 IdP Metadata 导入（XML/URL，支持多证书轮换） |
| `/api/directory-sync` | 同步源、同步运行、运行明细、冲突裁决、回调、SCIM 端点 |
| `/api/sessions` | 在线会话列表、强制指定会话下线、强制指定用户全部会话下线；可见范围与用户管理对齐——平台超管平台视角看全部、租户视角只看该租户，租户管理员只看本租户，非平台超管看不到也不能踢掉平台超管会话（越界按 404 处理） |
| `/api/auth/oauth` | OAuth 授权、回调、绑定、解绑、账号列表 |
| `/api/auth/enterprise` | 企业身份源发现、授权 URL、OIDC 回调、LDAP/AD 登录、SAML ACS 与票据兑换 |
| `/api/oauth-config` | OAuth provider 配置读取与保存 |
| `/api/api-tokens` | 个人 API Token 列表、创建、删除 |

## 维护要求

- 权限码以各域 `permissions.ts` 注册表为唯一来源；目录/页面由 `packages\shared\src\seed\menus` 和
  `page-permissions.ts` 生成，页面读权限与操作权限不再重复授权。
- 权限/数据权限行为以 `permissions.ts`、`data-scope.ts`、`user-group-access.ts` 为准。
- 企业身份源与通讯录同步的字段、枚举、API 以 `packages\shared\src\identity` 与对应路由为准。
- 文档只描述当前状态，不记录版本演进。
