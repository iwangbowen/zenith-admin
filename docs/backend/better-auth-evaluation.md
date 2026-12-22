# Better Auth 改造评估

> 评估时间：2026-12
> 评估基线：Better Auth **1.7.x**（当前 Latest；1.8 仍为 Beta）
> 前提：可以重建认证相关表结构、重新初始化种子数据，不要求兼容历史认证数据；业务数据表的 `users.id` / `members.id` 外键关系仍要保留。
> 本文是架构评估，不包含代码改动。

## 1. 结论摘要

**技术上可行，但不建议也不能一次性“整站替换”。** 推荐的定位是：

> **用 Better Auth 接管认证内核（凭据校验、会话、2FA、SSO、API Key 等），保留 Zenith 自研的租户/授权/契约/风控/审计外围。**

### 适合交给 Better Auth 的部分

- 管理员端用户名/手机号 + 密码登录的凭据校验与密码存储
- 会话存储、列表、吊销、多端登录管理（当前自研 JWT + Redis 会话体系）
- 2FA（TOTP / OTP / 备份码 / 可信设备）
- 企业 SSO 的 OIDC / SAML（插件支持运行时注册多家 IdP）
- 个人 API Token（`zat_`，API Key 插件）
- 登录方式扩展：Passkey、Magic Link、Email OTP、SMS OTP
- 未来的 SCIM 入站供给、OAuth 2.1 Provider（可选）

### 必须保留自研、不能交给 Better Auth 的部分

- **RBAC / 权限码 / 菜单 / 权限矩阵 / 数据范围 / 用户组 / 岗位部门**（Better Auth Admin 插件的 `createAccessControl` 太简单，不匹配）
- **租户模型 / 平台超管 / 租户到期 / 套餐 License / 席位配额 / 切换租户视角**（Organization 插件是“全局身份 + 多组织成员”，和 Zenith 的“用户归属单一租户 + 平台超管视角切换”不是同一种模型）
- **契约驱动 API 层**：`shared` 契约、`defineContractRoute`、`guard()`、Access/审计声明、OpenAPI、权限目录、MSW Mock、契约一致性测试
- **登录编排与风控**：账号×来源 IP 验证码挑战、登录失败突增告警、新设备风险动作、会话并发策略/冲突票据/实时踢下线、登录日志、风险事件
- **安全基础设施**：IP 访问控制、数据库配置限流、维护模式、CSRF/来源校验（外围）、数据脱敏、操作审计
- **目录同步引擎**（拉取型 LDAP/AD 同步、动态用户组规则）
- **开放平台业务语义**：开发者应用审核、Scope 目录、套餐配额、Open API 网关/签名/Webhook/计费统计

### 投入预估（1 名熟悉前后端与现有架构的工程师，含测试与回归）

| 范围 | 估算 |
| --- | --- |
| Phase 0 PoC + 方案定型 | 1.5–2.5 周 |
| 管理员端核心认证替换 + 前端/WS/测试适配 | 4–6 周 |
| 企业 SSO/OAuth/LDAP 桥接 | 2–3 周 |
| 会员端迁移（可选/二期） | 2–4 周 |
| 清理旧代码、文档、安全回归 | 1–2 周 |
| **管理员端合计** | **约 8–13 周（45–65 人日）** |
| **含会员端合计** | **约 12–18 周（65–90 人日）** |

> 不含开放平台 OAuth2 Provider 插件改造和 SCIM 插件替换，这两项建议作为独立后续项目。

### 值得做的场景

- 想减少自研认证安全代码的长期维护成本；
- 需要 Passkey / 更标准的 OIDC/SAML SSO / SCIM 等能力；
- 愿意接受前端从 `localStorage Bearer + refresh token` 迁移到 Cookie 会话（或双模式），并重构认证相关 UI/Mock/测试。

如果目标只是“省一点登录 CRUD”或“把权限模型也交给框架”，**不建议迁**。

---

## 2. 现状盘点

当前认证是完整的自研体系，Better Auth 的替换面主要集中在“认证内核”，但外围耦合很深。

| 领域 | 现状 | 关键位置 |
| --- | --- | --- |
| 管理员登录 | 用户名或手机号 + 密码，租户编码可选；图形验证码；登录失败守卫（账号×IP，达阈值才要求验证码，永不锁号）；登录失败突增告警 | `packages/server/src/services/identity/auth.service.ts`、`lib/login-challenge-guard.ts`、`middleware/auth.ts` |
| 令牌 | `Authorization: Bearer`；JWT HS256；access 2h + refresh 30d，共享 `jti`；refresh 一次性轮换；Redis 会话 + 黑名单 | `middleware/auth.ts`、`lib/jwt.ts`、`lib/session-manager.ts`、`lib/session-liveness.ts` |
| 主体活性 | 每请求核对用户/租户状态、到期、租户声明一致；5s TTL 缓存 + PG NOTIFY 失效广播 | `middleware/auth.ts`、`lib/subject-liveness.ts`、`lib/ttl-cache.ts` |
| 会话并发策略 | 租户设置 `maxSessions`、`scope`（全局/按终端）、`exceedAction`（踢最旧/拒绝新登录）；拒绝模式下用冲突票据让用户确认；WS 实时踢下线 | `services/identity/session-policy.service.ts` |
| MFA | 自研 TOTP、可信设备、恢复码因子枚举；租户级 `identitySecurity` 运行时策略 | `services/identity/identity-security.service.ts`、`shared/src/settings` |
| 企业认证 | 租户级 IdP 配置；OIDC / SAML（`@node-saml/node-saml`）/ LDAP（`ldapts`）；JIT 建号、角色授予、席位配额 | `services/identity/identity-providers/*`、`routes/identity/enterprise-auth.ts` |
| 社交 OAuth | GitHub / 钉钉 / 企业微信 / 飞书；配置存数据库、后台可配；账号绑定/解绑 | `lib/oauth/*`、`services/identity/oauth*.ts`、`routes/identity/oauth.ts` |
| API Token | `zat_` 前缀、SHA-256 摘要、按用户当前角色鉴权、最近使用节流回写 | `services/identity/api-tokens.service.ts`、`middleware/auth.ts` |
| 模拟登录 | 管理员模拟用户；只读/可操作两种模式；记录实际操作人、短时令牌、无 refresh、写请求门禁 | `services/identity/impersonation.service.ts`、`lib/impersonation-guard.ts` |
| 会员端 | 独立身份池 `members`；手机号短信登录 + 账号密码登录 + 注册/找回；独立 JWT `type: 'member'`；独立 Redis 会话与管理端严格隔离 | `services/member/member-auth.service.ts`、`middleware/member-auth.ts` |
| 授权 | RBAC 角色/权限码/直授权限/用户组/菜单/页面权限/权限矩阵/租户套餐功能集；契约 `access` 声明 + `guard()` | `lib/permissions.ts`、`lib/contract-route.ts`、`shared/src/identity/contracts/*` |
| 安全中间件 | CSRF、IP 访问控制、限流、维护模式、数据脱敏、操作/登录日志 | `middleware/*`、`lib/data-mask/*` |
| 前端传输 | access/refresh token 存 `localStorage`；401 single-flight 刷新；多账号停靠（保存 refresh token）；Electron 打包后 `file://` 加载页面 | `web/src/utils/http-client.ts`、`lib/account-store.ts`、`packages/electron/src/main.ts` |
| WebSocket | 握手从 `Sec-WebSocket-Protocol: zenith-auth, <accessToken>` 取 JWT；复用主体活性校验 | `server/src/lib/ws-auth.ts` |
| 开放平台 OAuth2 | 自研 OAuth 2.1 授权码 + PKCE、客户端凭证、刷新、撤销、内省、UserInfo；应用审核、Scope、套餐、网关、Webhook 等业务 | `services/open-platform/oauth2-*.ts`、`routes/open-platform/oauth2-auth.ts` |
| 目录同步 | 自研连接器 + 定时/回调同步 + 动态用户组 + 席位校验 | `services/identity/directory-sync-*.ts` |

认证相关契约路由约 51 个（`auth` 35 个，`enterprise-auth`/`oauth`/`identity-security`/`api-tokens` 16 个），前端页面、MSW handler、契约测试均围绕这些契约构建。

---

## 3. Better Auth 能力映射

| 能力 | Better Auth 1.7 支持 | 结论 | 差距 / 适配工作 |
| --- | --- | --- | --- |
| 邮箱/用户名/手机号 + 密码 | 核心 email/password；`username`、`phoneNumber` 插件 | **部分替换** | 核心要求 email 全局唯一；租户内唯一（`tenantId + username/email/phone`）需自建解析层或虚拟邮箱；密码从 `users.password` 移到 `account` 表；密码策略校验需 hook |
| 会话 | 核心 opaque Cookie 会话；支持 secondary storage（Redis，官方 `@better-auth/redis-storage`）、`storeSessionInDatabase`、会话列表/吊销 | **替换** | 从“JWT 2h + refresh 30d 轮换”变为服务端会话；需确定 Cookie/Bearer 传输方式；`cookieCache` 会延迟吊销，敏感场景应关闭或极短缓存 |
| 外部 JWT | `jwt` 插件（JWKS）、`bearer` 插件 | **不完全等价** | `jwt` 插件是给外部服务验证的会话 JWT，不是 refresh 轮换；`bearer` 插件是拿会话 token 走 Bearer；当前 2h/30d 双令牌语义需要接受变化 |
| 2FA / 可信设备 | `twoFactor` 插件：TOTP、OTP（email/SMS）、备份码、可信设备、失败锁定 | **替换主体** | 租户级 `identitySecurity.mfa`、风险动作、登录挑战编排、恢复码因子管理仍需外围实现；插件配置多为实例级静态配置，动态租户策略要走 hook/门面 |
| 企业 OIDC / SAML | `@better-auth/sso`：运行时注册 provider、OIDC discovery、SAML 2.0、IdP-initiated、SLO、域验证、用户解析/供给 hook | **较好替换** | 需把租户 IdP 配置映射到 SSO provider（`organizationId` 或扩展字段/桥接表）；JIT 租户/角色/席位/用户组规则需放 `resolveUser`/provisioning 回调；动态配置注册权限要收口到管理员 |
| LDAP / AD 登录 | 无一方插件 | **保留自研** | 保留 `ldapts` 校验，验证成功后桥接 Better Auth 创建会话；或写自定义插件 |
| 社交 OAuth 登录 | 内置 GitHub 等；`genericOAuth` 支持任意 OAuth/OIDC；账号绑定/解绑 | **可替换，但有配置模型差异** | 钉钉/企业微信/飞书需用 `genericOAuth` 自定义 `getToken`/`getUserInfo`；Better Auth 的 provider 配置是启动时静态的，而当前是数据库后台动态配置（改配置需重启或重建实例）。也可先保留现有 OAuth 适配器，只把回调成功后的会话签发接到 Better Auth |
| 个人 API Key | `@better-auth/api-key`：创建/校验/列表/删除、前缀、过期、元数据、权限、限流、secondary storage、organization keys | **可替换** | 现有 `zat_` 契约/UI 可保留为门面；角色权限口径需从“用户当前角色”映射到 key permissions 或校验后仍走我们的权限计算；`lastUsedAt` 节流语义需适配 |
| Admin 插件（用户管理/角色/封禁/模拟） | 有基础用户 CRUD、封禁、角色 AC、模拟登录（默认 1h） | **不建议用于业务用户管理** | 现有用户 CRUD 涉及部门/岗位/租户/权限码/直授/数据范围，Admin 插件覆盖不了；模拟登录现有“只读/可操作 + 操作人审计 + 写门禁”比插件完整，可保留自研或扩展 |
| Organization 多租户 | 全局用户 + 组织成员 + 会话 `activeOrganizationId` + 组织级角色/邀请/团队 | **不匹配，不建议采用** | Zenith 是单租户归属 + 平台超管视角切换；采用 Organization 会触发全站用户模型/权限/数据范围/外键/席位重构 |
| RBAC / 权限矩阵 | Admin 插件 `createAccessControl` 仅 resource/action 声明 | **保留自研** | 契约 `access`、权限码、菜单页面权限、权限目录、用户组、租户套餐功能门控全部保留 |
| 登录失败守卫 / 验证码 | 内置按路径/IP 限流；captcha 插件仅支持 reCAPTCHA/Turnstile/hCaptcha/CaptchaFox/BotID | **保留自研** | 自研 SVG 验证码、账号×IP 失败计数、分布式来源升级为账号级挑战、突增告警都不在插件能力内；需在门面/hook 中保留 |
| 会话并发策略 / 冲突票据 / 强制下线 | 会话列表/吊销 API | **保留自研逻辑，适配存储** | 基于 Better Auth 会话查询/吊销 + 自定义会话字段（clientKind 等）实现；WS 踢下线仍走现有 ws-manager |
| 模拟登录 | Admin 插件基础能力 | **保留自研或定制** | 只读模拟、操作人校验、写请求拒绝、审计记录需自定义；可复用 Better Auth 会话创建能力 |
| 登录日志/风险事件/操作审计 | hooks / databaseHooks；Infrastructure 有审计插件但属于额外托管/商业能力 | **保留自研** | 通过 hook/门面记录登录成功、失败、MFA、OAuth/SSO 事件；风险引擎和告警保留 |
| IP 访问控制 / 限流 / 维护模式 / 数据脱敏 | 无对应 | **保留自研** | 注意中间件顺序：Better Auth 路由也要经过这些门禁（认证入口例外按需配置） |
| 会员端 | 无独立双身份池概念；可建第二个 Better Auth 实例或统一 user 表 | **二期/独立实例** | 手机短信 OTP 插件可复用，但短信服务、登录守卫、会员业务字段和隔离策略要适配；不建议与管理员池混用同一表而不做隔离 |
| 开放平台 OAuth 2.1 Provider | `@better-auth/oauth-provider`（授权码 + PKCE、client credentials、refresh、内省、撤销、OIDC、动态注册等），另有 `device-authorization`/MCP | **可选后续** | 协议层可替换，但开发者应用审核/环境、Scope 目录、套餐与配额、Open API 网关/签名/Webhook/统计是业务能力，仍需自研；当前开放平台可保持不动 |
| 目录同步 / SCIM | `@better-auth/scim` 仅入站 SCIM 2.0 供给；无拉取型目录同步引擎 | **保留现有引擎** | 可选后续用 SCIM 插件承接外部目录主动推送；现有 LDAP/AD 拉取、动态用户组、席位逻辑保留 |
| WebSocket 鉴权 | 无内置 WS 协议 | **适配** | 浏览器同站可用 Cookie 握手；Electron/跨站场景用 Bearer 会话 token 或 JWT 插件签发短时令牌；现有 `ws-auth.ts` 需改 |
| 前端多账号停靠 | `multiSession` 插件基于 Cookie 维护多账号会话 | **需重做/调整** | 现有 `account-store` 保存停靠账号 refreshToken；迁移后要改用多会话插件或重新设计 Bearer 模式下的凭据存放，安全模型也会变化 |
| Demo / MSW | Better Auth 使用 Cookie 会话 | **需专门方案** | MSW 难以真实模拟 HttpOnly Cookie；Demo 模式可能需要 mock auth 适配层，或保留 Bearer/i18n 模拟会话方案 |
| 密码找回/重置 | 内置 email reset/verification 流程 | **部分保留自研** | 若登录主键是租户内用户名/手机号 + 虚拟 email，内置按 email 发信流程不可直接用，推荐保留现有 forgot/reset 流程，底层改调 Better Auth 密码更新 |

---

## 4. 关键架构差异与决策点

### 4.1 用户与租户模型（最大障碍）

现状：

- `users` 是租户内业务主体：唯一约束是 `(tenant_id, username)`、`(tenant_id, email)`、`(tenant_id, phone)`，且 `email`/`phone` 可空，登录标识是用户名或手机号（不是邮箱）。
- `members` 是第二个独立身份池，同样按租户隔离。
- 业务表大量以 `users.id`（integer identity）为外键，`currentUser()`、角色、数据范围、租户条件都依赖业务用户 id 与 `tenantId`。

Better Auth：

- 核心 `user` 默认要求全局唯一 `email`；`username`、`phoneNumber` 插件同样默认全局唯一。
- 多租户靠 Organization 插件：一个全局 `user` 加入多个 `organization`，会话里存 `activeOrganizationId`。

#### 方案 A（推荐）：独立 auth schema + 业务用户桥接

- Better Auth 拥有独立的认证表（建议独立 PG schema，如 `auth`，或 `auth_*` 前缀）：`user`、`session`、`account`、`verification` 及插件表。
- 业务 `public.users` 保持现有 integer id、租户字段、部门/岗位/权限/业务外键不变；新增唯一列 `auth_user_id` 关联 Better Auth user。
- Better Auth user 的 `email` 用作**内部登录键**（例如 `${tenantId}:${username}@auth.local` 这类虚拟值），真实用户名/手机号/邮箱仍在业务 `users` 表，并由现有唯一约束保证租户内唯一。
- 登录门面：先按 `tenantCode + username/phone` 查业务用户 → 取 `auth_user_id` → 取虚拟 email → 调 `auth.api.signInEmail` 完成密码校验/2FA/会话创建 → 中间件按 auth session 反查业务用户（带现有 TTL 缓存）。
- 优点：
  - 不触碰业务表结构、`users.id` 外键、权限/租户/数据范围代码；
  - 不跟 Better Auth 的全局 email 唯一约束、必填列、插件 schema 硬碰硬；
  - 未来会员端可再做一套独立 Better Auth 实例/schema，不污染管理员池；
  - 仍保留“密码校验、会话、2FA、SSO、API Key”由 Better Auth 负责的核心收益。
- 代价：
  - 多一张用户表/映射与一次解析（可缓存）；
  - 建号/删除/禁用/改密需要同步两张表（hook/事务/补偿）；
  - Better Auth 内置的 email 验证/重置密码流按虚拟 email 无法直接发信，找回密码/邮件验证需保留自研流程并调用 Better Auth 更新密码；
  - OAuth/SSO 首次自动建号时，要在 hook 中根据 provider/租户/邀请信息创建业务用户并绑定 `auth_user_id`。

#### 方案 B：Better Auth 核心表直接充当 `users`

- 把 `users` 改造成 Better Auth 的 user 表，业务字段作为 `additionalFields`，密码移到 `account`。
- 需要解决：`email` 必填且全局唯一（只能存虚拟邮箱或放弃租户内重复）、integer id 兼容（`generateId: false` / identity 生成，但 Better Auth 内部 id 类型按 string 推断）、审计列/时间列/约束命名规范冲突、角色/部门等业务 CRUD 与 Better Auth 字段更新的一致性。
- 优点：少一张表、`session.user` 直接带业务字段。
- 结论：比方案 A 省一次映射，但长期耦合更强、坑更多，不推荐作为首选。

#### 方案 C：采用 Organization 插件做全局身份

- 把 Zenith 的 `tenant` 改成 Organization，一个人可加入多个租户，会话切 active organization。
- 这会改变当前 `users.tenant_id` 单归属模型，牵动所有业务表的外键归属、数据范围、角色授予、席位/套餐、邀请、平台超管视角切换，属于产品/领域大重构。
- 除非产品明确希望“一个人一个账号，多租户复用身份”，否则不建议。

> **建议**：先做方案 A 的 PoC；如果 PoC 显示虚拟 email 映射在 OAuth/SSO/密码找回上成本过高，再评估方案 C 的产品收益是否值得大改。

### 4.2 登录状态传输：Cookie 还是 Bearer

现状是 `localStorage` 存 JWT access/refresh token，前端请求适配器统一注入 Bearer 并处理 401 刷新；Electron 打包后通过 `file://` 加载页面；WebSocket 用子协议传 JWT。

Better Auth 默认是 **Cookie 会话**（opaque session token，HttpOnly），也可以启用 `bearer` 插件把会话 token 作为 Bearer 使用。两种路线影响面：

| 维度 | Cookie 会话（推荐浏览器端） | Bearer 会话（最接近现状） |
| --- | --- | --- |
| 安全 | XSS 无法读 token，CSRF 由 trustedOrigins/框架处理 | 仍存 localStorage，XSS 风险保留 |
| 前端改造 | 请求不再注入 Authorization/刷新；删除刷新队列/停靠 refresh 逻辑；改 `AuthProvider`、`http-client`、登录页、账号切换、审批入口 | 前端改动较小，但 2h/30d 刷新语义变为长会话 token，token 生命周期管理更简单也更“危险” |
| Electron | `file://` + 跨源 Cookie 不可靠，需自定义 app:// 协议或 Bearer 模式 | 与现状一致，最稳 |
| 部署/CSRF | 需配置 `baseURL`、`trustedOrigins`、CORS credentials；同源 nginx 最顺 | 现有 CORS/CSRF 改动较小 |
| WebSocket | 同站握手可带 Cookie；跨源不行 | 子协议传会话 token（需确认 bearer 插件与 `getSession` 对自定义 headers 的行为） |
| Demo/MSW | 需解决 Cookie mock 问题 | Mock 更自然 |
| 多账号停靠 | 改用 `multiSession` 插件（Cookie 方案）或重新设计 | 可继续保存多个会话 token，但每个都是全权会话 |

可行折中方案：

1. **浏览器端 Cookie + Electron/WS/外部集成用 Bearer 插件**：Better Auth 同时启用会话 Cookie 与 `bearer` 插件，请求按客户端类型走不同传输；`about:blank`/`file://` 的 Electron 走 Bearer；需要验证 `set-auth-token` 与会话 Cookie 同时存在时的行为。
2. **统一 Bearer 先过渡**：一期保留现有前端存储/注入框架，只把 token 生成来源换成 Better Auth 会话 token；后续再切 Cookie。安全收益降低，但改造面最小、风险最低。
3. **统一 Cookie**：最干净，但要解决 Electron 协议、跨源部署、Demo、多账号切换，至少要 1–2 周专项验证。

> **建议**：PoC 同时验证 Cookie 与 Bearer 两种模式，把“浏览器 Cookie + Electron/WS Bearer”作为目标方案；若 Electron 或 Demo 阻力过大，允许一期先 Bearer 过渡。

### 4.3 登录编排：现有自定义流程与 Better Auth 端点管线

Zenith 的一次管理员登录不是简单“校验密码发 token”，而是：

```text
租户解析/校验 → 验证码（按需）→ 失败守卫计数 → 密码校验
  → 账号/租户状态与到期 → 风险动作（allow/challenge/block）
  → MFA 挑战（TOTP/可信设备）
  → 会话并发策略（踢旧/冲突票据确认）
  → 写登录日志/会话注册 → 签发令牌
```

Better Auth 的 `/sign-in/*`、`/two-factor/*` 有自己的固定管线、挑战状态与响应格式。可用的扩展点：

- `hooks.before/after`（`createAuthMiddleware`）：拦截/改写请求、记录成功/失败、抛 `APIError`；
- `databaseHooks`（user/session/account/verification create/update/delete）：建号/建会话前校验、会话创建后副作用；
- 自定义插件（自定义 endpoint、schema、middleware）；
- 服务端直接调用 `auth.api.*`（可 `returnHeaders()` 转发 Set-Cookie）。

需要重点验证/设计的点：

1. **调用方式**：建议保留现有契约路由作为门面（`/api/auth/login` 等），内部调 `auth.api`；还是直接把部分 Better Auth 端点暴露给前端。
   - 门面方式的收益：保留 `okBody/errBody`、契约类型、MSW、OpenAPI/权限目录/审计声明、现有前端 page 调用与测试；代价是响应/错误码映射和 Set-Cookie 转发需手工处理，且 Better Auth 客户端 hooks 用不上。
   - 直接暴露的收益：少写适配、直接用 Better Auth Client 插件；代价是 51 个认证契约、OpenAPI/契约一致性测试、Mock、UI 错误处理都要改，且 `/api/auth` 路径与现有契约冲突（Better Auth 必须另设 `basePath`，如 `/api/better-auth`）。
   - **建议**：业务面向的登录/用户/会话接口走“契约门面 + `auth.api`”，纯协议回调（OAuth/SSO/SAML ACS/SCIM 若启用）可直接挂载 Better Auth handler（单独 basePath）。
2. **会话创建拦截**：风险动作“challenge”、会话并发“reject-new”都要求在最终返回客户端前阻止/替换会话。Better Auth 在 `/sign-in/email` 或 `/two-factor/verify-totp` 内部创建会话，门面需要：
   - 在调用前做冲突预检（非 MFA）或验证后立刻检查；
   - 不满足策略时调用吊销接口删除刚创建的会话，或通过 `databaseHooks.session.create.before` 抛错阻断；
   - 冲突票据确认后重新执行登录/创建会话。该链路要在 PoC 中验证 `session.create.before` 能否拿到租户/客户端信息并可靠阻断。
3. **失败守卫与验证码**：Better Auth 内置基于路径/IP 的限流与 captcha 插件（仅第三方 SaaS 验证码）不符合“账号×IP 计数、达阈值才要图形验证码、账号不锁定”的策略；保留自研守卫，在门面调用 `auth.api` 前后记录失败/成功，并在失败来源达到阈值时要求验证码。
4. **密码策略**：租户级 `identitySecurity.password.*` 是运行时配置，Better Auth 配置在启动时固定；需要自定义 `before` hook 或门面校验。
5. **登录日志/审计**：失败尝试通常不会走到 better-auth 的 after hook 成功分支，需在门面 try/catch 或 `hooks.after` 检查 `ctx.context.returned` 记录；SSO/OAuth/2FA 的每条登录路径都要覆盖，建议统一封装“登录结果记录器”。
6. **响应格式**：Better Auth 使用自己的错误码/JSON 形状，与 `errBody`、业务错误文案映射需要一张转换表；契约测试要新增对应断言。
7. **CSRF/中间件顺序**：Better Auth 自带 Origin 校验；当前全局 CSRF 中间件对 JSON 不拦截，但挂载 Better Auth 路由后仍要确保请求先经过请求上下文、CORS、限流、IP 访问控制、维护模式（维护模式的认证例外/放行要同步调整，不能把 `/api/auth/*` 简单全放）。

### 4.4 两个身份池（管理员 / 会员）

- Better Auth 没有“用户类型隔离”的一等概念；同一实例下所有用户共享登录端点。
- 现有代码强依赖 `type: 'member'` / `type: 'member-refresh'` 防跨池；迁移后若混在一个 Better Auth 实例，必须用 `userType` 附加字段 + 登录后置校验 + 端点隔离，容易遗漏，风险高。
- **建议**：管理员端先迁移；会员端要么保持自研（成本低），要么建**第二个 Better Auth 实例 + 独立表前缀/schema**，使用 phoneNumber 插件发短信 OTP + 密码登录，业务侧仍用 `members` 表桥接。不要为了省一个实例把两类账号混表。

### 4.5 与现有架构的集成约束

| 关注点 | 处理方式 |
| --- | --- |
| 路由冲突 | 现有管理端认证契约占用了 `/api/auth/*`；Better Auth 必须设置独立 `basePath`（如 `/api/better-auth`），业务契约路径保持不变或统一改版 |
| 认证上下文 | 新 `authMiddleware` 适配器：`auth.api.getSession({ headers })` → 解析 `authUserId` → 查业务用户/租户/角色/权限（复用现有缓存与失效广播）→ 产出与现有 `JwtPayload` 兼容的上下文，`guard()`、权限目录、WS 鉴权尽量不动 |
| 主体活性与吊销 | 保留每请求用户/租户状态校验（缓存 + NOTIFY 失效）；禁用/删除/改密/租户停用/改到过期时调用 Better Auth 会话吊销（或删除该用户全部会话）+ 现有 WS 强制下线；会话并发策略、在线列表、trusted device 均需适配 Better Auth 会话字段 |
| 会话存储 | 使用 `secondaryStorage`（Redis）+ `session.storeSessionInDatabase: true`，便于故障回退和 OAuth Provider 场景；需确认 Redis 故障时 Better Auth 的降级行为（当前系统是 fail-open 最长 2h）并压测 |
| Drizzle/Schema | 使用 `@better-auth/drizzle-adapter`（`provider: 'pg'`，开启 `transaction: true` 以支持事务型流程/SCIM）；独立 schema 可避免与现有 `idColumn()`、`timestamptz()`、审计列、约束命名规范冲突；如放 public 则需显式映射表/字段名并对齐 `casing: 'snake_case'` |
| 运行时设置 | Better Auth 实例配置是启动时静态的；`identitySecurity` 的租户级动态策略（MFA 开关/模式、可信设备天数、会话并发、登录挑战、密码策略）必须通过门面/hook/自定义插件实现，不能直接塞进 Better Auth options |
| 契约与 Mock | 若走门面，前端 `api()`/MSW handler/类型大多保留，但登录响应（不再返回 access/refresh token 或返回值变为会话用户）会破坏现有断言与账号停靠；`app.contract.test.ts`、权限目录、OpenAPI 安全方案需要同步调整；Better Auth 自身端点不在 Zod 契约/OAS 中 |
| 前端 | `AuthProvider`、`http-client.ts`（移除/简化 refresh 队列）、`account-store`（停靠账号改为多会话）、`approval/lib/session.ts`、`impersonation-store`、登录页/MFA 页/OAuth 回调页、WebSocket hooks、Demo 模式均需改动 |
| Electron | 打包后 `loadFile`（`file://`）与 Cookie 跨源限制需实测；必要时 Electron 走 Bearer 会话 token |
| 可观测性/合规 | Better Auth 默认可能上报匿名 telemetry，评估是否关闭；审计/操作日志字段和脱敏规则不变；登录日志 IP/UA 由门面传入而不是信请求头 |
| 版本与依赖 | 锁定 1.7.x 稳定版；插件拆分为独立包（`@better-auth/drizzle-adapter`、`@better-auth/redis-storage`、`@better-auth/sso`、`@better-auth/scim`、`@better-auth/api-key`、`@better-auth/oauth-provider` 等）；关注 1.8 Beta 的 token 类型/协议变更，不追 Beta |

---

## 5. 分阶段实施建议

### Phase 0：PoC（1.5–2.5 周，先验证再立项）

目标：在独立分支/独立 schema 上跑通最小闭环，验证最不确定的 6 件事。

1. Hono 挂载 Better Auth（独立 `basePath`）+ Drizzle adapter（`transaction: true`）+ PG + Redis secondary storage + `storeSessionInDatabase`。
2. 方案 A 桥接：虚拟 email + 业务 `users` 映射；用现有 `users` 种子（重建）验证登录/登出/改密/禁用吊销。
3. 登录门面：`/api/auth/login`（契约）→ 守卫 → `auth.api.signInEmail` → 2FA → 会话并发策略（至少验证 `session.create.before` 或创建后吊销）→ 返回契约格式。
4. 传输模式验证：浏览器 Cookie、Electron `file://`、WebSocket 子协议、MSW Demo 各做一个最小验证。
5. 中间件链整合：CSRF、CORS、IP 控制、限流、维护模式、主体活性、`guard()` + 权限码/权限目录测试、`app.contract.test.ts` 的影响范围。
6. 迁移一个高风险能力：`twoFactor`（TOTP + 可信设备）与 `api-key`（`zat_` 校验），确认租户动态设置、错误码、日志可落入现有模型。

**PoC 退出门槛 / 停止条件**：

- 若方案 A 的虚拟 email 映射无法同时满足登录、改密、OAuth/SSO 自动建号且逻辑可维护 → 重新评估方案 C 或停止；
- 若 Electron/Cookie/Bearer/WS 至少两条无法并行工作 → 降级为 Bearer 过渡或停止；
- 若无法可靠在会话创建前阻断“拒绝新登录/风险挑战”流程 → 说明需要把登录编排更多留在自研侧（用 Better Auth 内部 adapter 创建会话），重新评估收益；
- 若 Drizzle adapter 与现有 PG 驱动/事务/类型检查存在阻塞性不兼容 → 停止。

### Phase 1：管理员端核心认证替换（4–6 周）

- 独立 auth schema 迁移、种子与启动初始化（Better Auth CLI 生成与 drizzle-kit 迁移的取舍）。
- 替换登录、登出、找回/重置密码、改密、`/me`、会话列表/删除；移除 JWT/refresh 轮换/黑名单代码。
- MFA、可信设备、API Token、模拟登录、会话并发策略、登录日志/风控接入。
- 前端 `AuthProvider`/`http-client`/多账号/审批入口/WebSocket 适配；Demo 模式方案落地。
- 同步契约/OpenAPI/MSW/测试/权限目录；删除旧的 `lib/jwt.ts`、`lib/session-manager.ts`、`services/identity/auth.service.ts` 中迁移部分。
- 回归：登录守卫、限流、IP 控制、维护模式、审计、脱敏、租户切换、模拟只读门禁。

### Phase 2：企业认证与 OAuth（2–3 周）

- `@better-auth/sso` 承接 OIDC/SAML：租户 IdP 注册/更新/删除门面、JIT 建号、角色授予、席位、租户状态、日志。
- 社交 OAuth：决定用 `genericOAuth`（需解决 DB 动态配置）还是保留现有适配器 + Better Auth 会话桥接。
- LDAP 保留自研校验 + Better Auth 会话桥接。
- 目录同步引擎保持不动，只改认证入口结果写入；`@better-auth/scim` 留作后续。

### Phase 3：会员端（可选，2–4 周）

- 独立 Better Auth 实例/schema；手机号 OTP（phoneNumber 插件 + 现有短信服务/模板/日志）、密码登录、注册、找回。
- 会员 `members` 桥接、独立中间件/会话策略；确认与管理端完全隔离。
- 或维持自研，仅记录“待迁移”，降低一期风险。

### Phase 4：后续可选

- 开放平台用 `@better-auth/oauth-provider` 替换自研协议端点（保留应用审核/Scope/套餐/网关/Webhook/计费）。
- `@better-auth/scim` 承接入站 SCIM。
- Passkey、Magic Link、Email OTP 等新能力按产品需要启用。

---

## 6. 风险与待确认事项

### 高风险

1. **租户内唯一登录标识**：Better Auth 全局唯一与 Zenith 租户内唯一冲突；方案 A 的虚拟 email 是可行 workaround，但会把“真实 email 流程”切成自研，需产品接受。
2. **自定义登录编排**：失败守卫/验证码/风险挑战/会话并发/模拟只读这些逻辑与 Better Auth 固定端点管线存在摩擦；这是决定“改造是否真省事”的关键。
3. **传输层切换**：Cookie 会话影响前端、Electron、WS、Demo、多账号切换；Bearer 过渡则保留部分 XSS 风险。
4. **双身份池**：会员端不要与管理端混用实例；独立实例意味着两套迁移/升级/监控。
5. **动态运行时设置**：租户级 MFA/密码/会话策略不能直接作为 Better Auth 静态 options；需要自建 hook/门面，且要覆盖所有登录路径（密码、OAuth、SSO、LDAP、API Key、模拟）。
6. **契约与测试资产**：51 个认证契约、权限目录、OpenAPI、MSW、契约一致性测试是现有架构的核心资产，门面方式能减轻但不能完全避免改造。

### 需要产品或架构拍板的问题

1. 登录主键是否必须保持“租户内唯一”？能否接受全局唯一邮箱/账号（方案 C）？
2. 浏览器端是否接受 Cookie 会话？Electron 是否接受 Bearer 会话 token 作为例外？Demo 模式如何取舍？
3. 会员端是否同一期迁移，还是保持自研/二期？
4. 现有会话并发策略、风险动作、登录失败守卫是必须 100% 保留，还是可以简化？
5. 社交 OAuth 的 DB 动态配置是否允许改为环境变量/重启生效，或保留现有适配器？
6. 是否引入 Passkey/SCIM/OAuth Provider 等新需求来驱动这次投资？若只是替换同等能力，收益主要是长期维护与安全基线。
7. 是否接受 Better Auth 的版本节奏与插件包拆分，以及 1.7 → 1.8 的升级成本？

### 建议的决策门槛

- **先做 Phase 0 PoC 再决定是否全面迁移**；
- 如果 PoC 通过，建议**管理员端核心认证先迁、领域层与风控外围保留、会员端二期**；
- 如果 PoC 发现方案 A 的桥接/登录编排维护成本接近自研，或 Cookie/Electron/WS 改造超出预期，建议只选择性引入 Better Auth 的独立模块（如 SSO 插件或 2FA 实现思路）而不做整体替换，避免“半迁移”同时维护两套认证。

---

## 7. 参考

- Better Auth 1.7 文档索引：<https://better-auth.com/docs/llms.txt>
- Hono 集成：<https://better-auth.com/docs/integrations/hono>
- 会话管理：<https://better-auth.com/docs/concepts/session-management>
- 数据库与 secondary storage：<https://better-auth.com/docs/concepts/database>
- Drizzle Adapter：<https://better-auth.com/docs/adapters/drizzle>
- Hooks：<https://better-auth.com/docs/concepts/hooks>
- 2FA：<https://better-auth.com/docs/plugins/2fa>
- SSO：<https://better-auth.com/docs/plugins/sso>
- SCIM：<https://better-auth.com/docs/plugins/scim>
- API Key：<https://better-auth.com/docs/plugins/api-key>
- JWT / Bearer：<https://better-auth.com/docs/plugins/jwt>、<https://better-auth.com/docs/plugins/bearer>
- OAuth Provider：<https://better-auth.com/docs/plugins/oauth-provider>
- 项目现状：[docs/backend/security.md](./security.md)、[docs/backend/oauth.md](./oauth.md)
