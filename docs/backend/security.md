# 安全体系

本文描述后端安全边界、认证授权、中间件和与安全相关的治理能力。实现入口以 `packages/server/src/app.ts`、`packages/server/src/middleware/*`、`packages/server/src/routes/identity/*`、`packages/server/src/routes/platform/*` 为准。

## 中间件链路

`createApp()` 通过 `app-core.ts` 在路由挂载前装配全局中间件，主要顺序如下：

1. Prometheus / HTTP metrics / OpenTelemetry（按配置启用）。
2. `requestId`、`contextStorage`、`requestTrace` 与有界异步 API 访问日志采集。
3. `secureHeaders`。
4. `compress`：排除长连接、大文件、AI 流、客户端制品等响应。
5. CORS 与 Mastra CORS。
6. CSRF：排除 SAML ACS、开放平台 OAuth2 token / authorize、Open API 等回调型接口。
7. Hono logger、HTTP 流量日志、可选 Server-Timing。
8. 可选请求体大小限制与 `/api/*` 请求超时。
9. IP 访问控制。
10. 认证入口的具名 IP 防护：`auth`、`captcha`、`sensitive` 等。
11. 认证前 IP / IP+资源路径限流。
12. 维护模式：读取全局时段，执行维护门禁或按完整方法 / 路径例外继续；需要通行时复用管理员认证。
13. 业务路由：认证器验证管理员、会员或开放应用后执行身份路径限流，再继续各路由的权限、Scope 与具名业务保护。

## 认证令牌

管理端 API 使用 `Authorization: Bearer <token>`。`authMiddleware` 支持两类凭据：

- 管理员 JWT；
- 个人 API Token，令牌前缀为 `zat_`，服务端按 SHA-256 摘要校验。

JWT payload 包含：`userId`、`username`、`roles`、`tenantId`、可选 `viewingTenantId`、`jti`、`authType`、`apiTokenId`。管理端接口拒绝会员 token。Access token 有效期为 2 小时，Refresh token 有效期为 30 天，同一次签发共享同一个 `jti`。

会话状态保存在 Redis，每个 `jti` 对应三类 key：`session:{jti}`（在线会话，8h 滑动 TTL）、`refresh:{jti}`（refresh 授权，30d）、`blacklist:{jti}`（吊销标记，2h）。refresh token 本身只是承载 `jti` 的凭据，能否续签以 `refresh:{jti}` 是否存在为准；登出、强制下线、改密 / 重置密码、管理员重置密码、禁用 / 删除用户、停用租户或把租户改到已过期都会吊销 `jti`（写黑名单 + 删除会话与 refresh 授权），因此未过期的 access token 与 refresh token 会同时立即失效。认证中间件会检查黑名单并 touch 会话；Redis 访问异常时采用 fail-open（最长 2h 窗口）。会话缺失但 JWT 合法且未被吊销时，服务端会懒重建会话记录（仅影响在线列表，不会重新签发 refresh 授权）。

JWT 签名有效不等于主体仍然有效：认证中间件（`middleware/auth.ts` 的 `checkAdminJwtSubject`，WebSocket 升级鉴权复用同一函数）还会核对用户 / 所属租户的权威行——用户被禁用、租户停用或到期、JWT 中的租户声明与库中不一致、平台管理员切换视角的租户失效，都会直接拒绝。权威行经进程内副本读取（`lib/ttl-cache.ts`，5s TTL、关闭 stale-while-revalidate、单飞），失效由 `users` / `tenants` 表上的 `notify_cache_invalidate` 触发器经 `invalidation-bus` 广播到全部实例（`0002_integrity-triggers.sql`）；缓存的是原始行，`expireAt` 到点在请求时求值。NOTIFY 不可用（pgBouncer 事务池、监听降级）时新鲜度退回 TTL，且上述吊销 `jti` 的操作不经该缓存，黑名单检查仍即时生效。

## 登录、刷新与退出

管理端认证接口位于 `/api/auth`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/auth/captcha` | 获取当前配置的登录图形验证码（算术题或滑块，受 `captchaRateLimit` 限流，禁用缓存） |
| `POST` | `/api/auth/captcha/verify` | 滑块松手预校验：消费挑战并签发绑定 `captchaId` 的一次性登录凭证；失败返回新挑战（受 `captchaRateLimit` 限流，禁用缓存） |
| `POST` | `/api/auth/login` | 用户名或手机号 + 密码登录，可携带验证码、租户编码、设备信息、设备 ID、可信设备标记 |
| `POST` | `/api/auth/refresh` | 一次性消费 refresh 授权并**轮换**：返回新 `jti` 的 access token 与 refresh token，旧 `jti` 立即吊销；被盗的 refresh token 最多只能用一次 |
| `POST` | `/api/auth/logout` | 吊销当前 `jti`（access token 拉黑、refresh 授权删除、会话移除） |
| `POST` | `/api/auth/logout-by-refresh` | 按 refresh token 注销对应会话，用于多账号切换器移除停靠账号 |
| `GET` | `/api/auth/me` | 查询当前登录人 |

刷新令牌会校验用户状态、租户状态和租户到期时间。登录失败防护使用 Redis key：`login_attempt:t:{租户|platform}:{用户名}|{来源 IP}`（失败计数）、`login_sources:t:{租户|platform}:{用户名}`（窗口内失败来源 IP）、`login_failures:t:{租户|platform}:{用户名}`（窗口内账号失败总量）、`login_challenge:t:{租户|platform}:{用户名}`（需验证码的来源）、`login_burst:t:{租户|platform}:{用户名}:{原因}`（本窗口已告警标记）。用户名仅在租户内唯一，因此管理员侧必须带租户段；会员为全局账号体系，使用 `member:login_*` 同构键。以上均叠加 `REDIS_KEY_PREFIX`。

## 授权与审计

后台登录令牌操作的访问要求声明在契约操作的 `access` 上（`packages/shared/src/{域}/contracts/`）：权限码
（数组 = 任一即可）、`platformOnly`（`true` 始终仅平台超管；`'multi-tenant'` 仅多租户模式下要求平台超管，单租户部署按权限码）或 `'authenticated'`（登录即可）；写操作的审计声明在 `audit`，
License 门控在 `feature`。`defineContractRoute` 据此装配 `authMiddleware → platformAdminOnly → guard()`，路由文件只写 handler，
`app.contract.test.ts` 逐端点对账契约与运行时。`guard()` 负责：

- 校验权限码；
- 可选校验 License feature；
- 可选记录操作日志；
- 支持 `setAuditBeforeData()`、`setAuditAfterData()` 写入变更快照。

平台管理员判定使用 `platformAdminOnly()`（由契约 `access.platformOnly` 装配；`'multi-tenant'` 传入 `onlyInMultiTenant: true`，且平台专属路由固定进入 `platform` 数据库 scope）或 `isPlatformAdmin(user)`。在多租户模式下，平台超管必须同时满足 `roles` 包含 `super_admin` 且 `tenantId === null`。

### 接口与权限目录、权限矩阵

「系统管理 → 接口与权限」（`/system/access-catalog`，权限 `system:access-catalog:view`）包含两个只读 Tab：

- **接口目录**：全部契约操作的模块、方法、地址、认证方式、访问要求、审计与功能门控，并可按角色/用户查看接口判定。
- **权限目录**：权限码、形态（页面读 / 操作权限 / API-only）、绑定页面、路径、是否仅前端门控。

数据面：

| 端点 | 说明 |
| --- | --- |
| `GET /api/api-catalog` | 目录条目 + 引用到的权限码的注册表标签；`@zenith/shared/permission-catalog` 的 `buildApiCatalog()` 生成，服务端进程内缓存 |
| `GET /api/api-catalog/permissions` | 权限目录：权限码、形态、页面绑定；服务端由权限注册表和种子菜单派生 |
| `GET /api/permission-matrix/roles` | 各角色生效的权限码（页面读权限 + 显式能力，经租户套餐功能集过滤） |
| `GET /api/permission-matrix/users/{id}` | 用户生效的权限码（角色 + 直授页面/权限 + 用户组角色合并，与登录态下发口径一致） |

判定在浏览器内用 `@zenith/shared/permission-catalog-core` 的 `judgeOperation()` 完成，与门禁链同口径（平台超管全放行 →
`platformOnly` 限定 → 任一权限码命中）。前端只依赖 `permission-catalog-core` 这一叶子模块，不 import 契约聚合，
否则全部域契约会进入共享分包。

## 多因素、可信设备与登录风险

身份安全策略由运行时设置模块 `identitySecurity`（租户作用域，见[运行时设置](./settings.md)）和身份路由共同实现：

- `mfa.enabled`、`mfa.mode`、`mfa.rememberDeviceDays` 控制 MFA 与可信设备；
- `risk.enabled`、`risk.newDeviceAction` 控制新设备风险动作；
- `loginChallenge.maxAttemptsPerSource` / `loginChallenge.sourceLimit` / `loginChallenge.windowMinutes` / `loginChallenge.alert.*` 与 `password.*` 控制登录失败防护、突增告警与密码策略，按用户所属租户解析，未覆盖时继承平台值；
- 登录失败**按账号 × 来源 IP 计数**（`lib/login-challenge-guard.ts`）：达阈值只要求验证码，永不锁定账号——否则任何知道用户名的人都能用失败请求把真正的用户关在门外。失败来源 IP 数达到 `sourceLimit` 时升级为账号级验证码（应对分布式猜解），凭正确密码 + 验证码仍可登录；企业 LDAP 路径无验证码环节，只对失败的那个来源做节流；
- 登录图形验证码由平台级 `auth` 设置控制：`captchaEnabled` 总开关、`captchaProvider`（`math` 算术题 / `slider` 自研滑动拼图）、`captchaComplexity`；滑块图片由服务端 `sharp` 生成，正确偏移与容错仅存 Redis（5 分钟 TTL、`GETDEL` 一次性消费），滑块松手通过 `POST /api/auth/captcha/verify` 预校验并签发绑定 `captchaId` 的一次性登录凭证，状态查询与错误均 fail-closed；
- 登录失败**突增告警**：窗口内失败来源 IP 数或账号失败总量达到 `loginChallenge.alert` 阈值时，守卫返回一次 `bursts`，由 `services/identity/login-burst-alerts.service.ts` 通知身份安全策略管理员 / 登录风险查看者 / 平台超管（事件 `identity.login.burst_alert`，绕过免打扰）。接收人由权限码解析（`system:identity-security:manage` / `system:login-risk:list`）并叠加 `super_admin` 角色，范围经 `inheritedTenantCondition` 限定（租户告警同时送达平台超管）；去重由守卫的 `SET NX` 标记与 `notify` 的 dedupeKey 双重保证，同一账号同一原因每窗口一条；
- MFA 因子表为 `user_mfa_factors`，可信设备表为 `user_trusted_devices`；
- 登录风险事件写入 `login_risk_events`，查看要求独立的 `system:login-risk:list` 权限；列表与总数都按 `tenantCondition` 限定当前租户视角，不因策略继承而共享平台或其他租户的事件。

## IP 访问控制

IP 访问控制是平台级 API 接入策略，覆盖登录、OAuth、公开业务 API 和 WebSocket 握手；多租户下仅平台管理员管理。
黑名单优先，启用白名单必须非空；保存与版本恢复拒绝造成当前操作者自锁的变更。策略无效或无法加载时返回 503，不能静默关闭保护。

`getClientIp()` 只信任 `TRUSTED_PROXY_CIDRS` 内代理的转发头；非可信对端使用 TCP 来源。非 API 页面和已建立的 WebSocket 消息需要部署层控制。
名单格式、接口契约、来源诊断、安全日志及服务器恢复流程以 [IP 访问控制规范](./ip-access.md) 为准。

## 限流

接口保护、规则管理、身份阶段、多实例一致性、受控封禁及有界统计统一遵循[接口限流规范](./rate-limit.md)。规则是全局资源，多租户模式额外要求平台管理员；单租户按查看、管理、封禁和清理权限分别授权。开放平台套餐配额和工作流出站保护保持各自业务边界。

## 维护模式

维护模式对 API 和实时业务入口执行平台级门禁。查看、变更、日志与普通业务通行分别使用
`system:maintenance:view`、`system:maintenance:manage`、`system:maintenance:log`、`system:maintenance:bypass`，管理权限不代表可访问普通业务。
服务端校验当前启用账号、角色和权限，复用管理员令牌及会话校验；模拟身份不得管理或业务通行，多租户部署要求启用的平台超级管理员。

例外按 HTTP 方法与完整路径模板声明，覆盖必要认证链、健康探测及关键支付回调；OAuth 入口只放行注册的提供方，绑定账号等业务接口仍受门禁约束。
维护拒绝返回 503 和 `X-Zenith-Error: maintenance`；维护状态读取失败返回 `maintenance-unavailable`，客户端不得将所有 503 解释成维护。
管理恢复通路、HTTP / WebSocket 边界、事务版本控制和服务器本地恢复以[维护模式规范](./maintenance-mode.md)为准。

## 数据脱敏

数据脱敏是**契约驱动、出口强制**的：

- **声明**：敏感字段在 `@zenith/shared` 契约实体上用 `sensitive(z.string(), 'phone')` 标记（`core/sensitive.ts`），
  这是「哪些字段是 PII」的唯一真相。已声明：`User.email / phone`、`RoleUser.email`、`PositionMember.email`、
  `UserGroupMember.email`、`Tenant.contactPhone`、`Member.email / phone`、`MemberOption.phone`、`MemberRecharge.memberPhone`、
  `PaymentDispute.complainantPhone`、`SmsSendLog.phone`、`EmailSendLog.toEmail`。
- **注册表**：`defineContractRoute` 在路由定义时静态遍历响应 schema（`collectSensitiveFields`），把敏感字段登记进
  `lib/data-mask/registry.ts`——注册表即「本进程实际对外暴露的敏感字段全集」，不再扫描数据库列名猜测。
- **策略**：`data_mask_policies` 只保存与契约默认不同的覆盖记录（脱敏类型 / 自定义规则 / 豁免权限 / 停用）；
  没有记录的字段按契约默认类型脱敏、仅平台超管免脱敏。策略进程内缓存，`data_mask_policies` 表的
  `notify_cache_invalidate` 触发器经 `invalidation-bus` 让所有实例即时失效。
- **响应出口**：含敏感字段的 JSON 契约路由由 `lib/data-mask/boundary.ts` 自动包裹：handler 经 `c.json(okBody(...))`
  出口时按当前查看者的决策沿路径打码（顶层 / 分页 / 嵌套实体统一处理，写时复制不改写 handler 持有的对象）。
  决策：平台超管明文；策略停用不打码；拥有任一豁免权限（`exemptPermissions`）明文；其余打码。
  匿名 / 会员端 / 开放 API 请求按最严格口径打码。`unmasked: true` 的自视图端点（`/api/auth/me`、`/api/member/auth/me` 等）除外。
- **请求入口**：写操作请求体在敏感字段上携带「像脱敏输出」的值（`138****1234`）一律 400——
  这是非豁免用户把详情回填进表单再原样保存时会发生的事，放行等于把掩码写进数据库。前端配套
  `useSensitiveFormFields` + `SensitiveFormInput`：被打码的字段在编辑表单中锁定，点「修改」才可输入，未修改不提交。
- **按需查看明文**：`POST /api/data-mask/reveal`（权限 `system:data-mask:reveal`）按实体登记的加载器
  （`registerRevealSource`，复用该实体自己的读取函数与可见性口径）返回单个字段明文，逐次写操作日志
  （记录实体 / 记录 ID / 字段，不记录明文）。租户元数据 `Tenant.contactPhone` 的加载器仅平台管理员可用，
  避免通过 reveal 绕过租户管理接口门禁。前端 `SensitiveText` 提供查看按钮，明文 30 秒后自动恢复掩码。
- **脱敏原语 fail-closed**：手机号 / 邮箱 / 证件号等格式不符合预期时退回尾部保留策略，不放行明文；
  `custom` 缺规则用默认规则；类型：`phone`、`email`、`id_card`、`name`、`bank_card`、`address`、`redact`、`custom`。
- **导出中心**：列声明 `sensitive: true, maskKey: 'User.phone'` 绑定契约字段，脱敏导出按同一生效策略打码
  （策略停用即不再视为敏感，与页面口径一致）；导出不考虑查看者豁免。

接口位于 `/api/data-mask`：`GET /fields`（注册表 + 生效策略，`system:data-mask:list`）、
`GET /effective`（当前用户视角：被打码的字段键与是否可查看明文，登录即可）、
`PUT / DELETE /fields/{entity}/{field}`（保存 / 恢复默认策略，`system:data-mask:update`，多租户模式仅平台管理员）、
`POST /reveal`。权限 `system:data-mask:bypass` 是推荐配置到策略 `exemptPermissions` 的通用免脱敏权限码。

## 日志脱敏

应用日志、HTTP 流量日志（入站 / 出站）、操作审计、API 访问日志、异常采集请求快照统一经 `lib/sanitize.ts` 脱敏：密码 / token / secret / apiKey / cookie / authorization 等密钥字段替换为 `***`，手机号、邮箱、证件号、银行卡号按类型打码，URL 查询串中的凭证键同样隐藏；异常堆栈与嵌套 Error 消息也执行同一规则。业务代码新增日志入口时不得绕过统一 logger 直接写 stdout / 独立文件。

## 安全头、CORS、CSRF

- 安全响应头由 `secureHeaders` 设置，`X-Frame-Options: SAMEORIGIN` 对全部响应生效（本进程直出 CMS 前台、短链 / 退订 / 表单提示页等 HTML）。
- 直出 HTML 的内容安全策略由 `lib/html-security-headers.ts` 的中间件统一补齐：凡 `text/html` 且未自带 CSP 的响应，按正文实际包含的**可执行**内联 `<script>` 计算 sha256 哈希放行（不使用 `'unsafe-inline'`；JSON-LD 等数据块不参与哈希），并设置 `object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`frame-ancestors 'self'`，第三方仅放行 Cloudflare Turnstile；CMS 静态化产物出站时同样计算，`/api/docs`（Swagger UI，依赖 CDN 脚本）除外。该中间件位于 `compress` 内侧，读取的是压缩前正文。CMS 前台交互脚本以外链 `/_assets/islands.{hash}.js` 交付（`'self'` 放行），主题只保留内容恒定的暗色初始化与会员受众重载两段内联脚本，因此 CSP 头在同站各页面间恒定，可随页面进入缓存。
- 管理端 SPA 的 CSP 在 Vite 构建期注入入口 HTML 的 `<meta>`（`packages/web/vite.config.ts`），帧保护由 nginx 下发（见 [Docker 部署 · Nginx 行为](../guide/docker#nginx-行为)）。
- CORS 使用 `CORS_ORIGIN`；CSRF 的允许来源单独由 `ALLOWED_ORIGINS` 配置。
- `middleware/csrf.ts` 复用 Hono 来源检查：非 GET / HEAD / OPTIONS 且 Content-Type 为表单类型、`text/plain` 或缺失时，须通过 Origin 或 `Sec-Fetch-Site` 校验。JSON 请求不进入这项检查；`ALLOWED_ORIGINS` 为空时允许非空且非 `null` 的 Origin。
- 无 Origin 且无 `Sec-Fetch-Site` 的机器调用，只有携带非空 Bearer、首个命中端点先执行管理员或会员 Bearer 门禁时才豁免来源检查；后续令牌、账号 / 租户状态与权限校验照常执行。公开端点不会因附带 Bearer 获得豁免，`Origin: null` 也不视为缺失。
- SAML ACS、OAuth2 token / authorize 按精确路径豁免，开放网关按 `/api/open/` 前缀豁免，各自继续执行协议认证。CSRF 拒绝返回 `403 请求来源校验失败`；其他认证、权限及业务错误保留自身文案。

## 数据表速查

| 能力 | 表 |
| --- | --- |
| 登录日志 | `login_logs` |
| 操作日志 | `operation_logs` |
| IP 拦截日志 | `ip_access_logs` |
| 限流规则 | `rate_limit_rules` |
| OAuth 配置 | `oauth_configs` |
| OAuth 账号绑定 | `user_oauth_accounts` |
| MFA 因子 | `user_mfa_factors` |
| 可信设备 | `user_trusted_devices` |
| 登录风险事件 | `login_risk_events` |
| 数据脱敏策略 | `data_mask_policies` |
