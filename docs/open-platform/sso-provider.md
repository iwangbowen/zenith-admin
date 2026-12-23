# OIDC Provider 与 SAML IdP

Zenith Admin 作为标准身份提供方（IdP）向外部系统提供单点登录：支持 OIDC Authorization Code + PKCE、OIDC Discovery/JWKS、RP-Initiated Logout、Back-Channel Logout，以及 SAML 2.0 SSO / SLO。与「企业身份源」相反，本文描述的是 Zenith 对外签发身份令牌与断言，而不是对接外部 IdP。

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | `http://localhost:3300` | API 公网地址；用于 OIDC Issuer、JWKS、Token、UserInfo 与 SAML 端点 |
| `FRONTEND_BASE_URL` | `http://localhost:5373` | 浏览器授权页、登出页地址 |
| `OIDC_ISSUER` | `${PUBLIC_BASE_URL}/api/oauth2` | OIDC Issuer，需与 Discovery / ID Token `iss` 一致 |
| `OIDC_ID_TOKEN_TTL_SECONDS` | `600` | ID Token 有效期（秒） |
| `OIDC_KEY_PUBLISH_DAYS` | `30` | 旧签名密钥在 JWKS / SAML Metadata 中的过渡发布时间（天） |
| `OIDC_BACKCHANNEL_TIMEOUT_MS` | `10000` | Back-Channel Logout 单次投递超时（毫秒） |
| `FIELD_ENCRYPTION_KEY` | 必填 | AES-256-GCM 加密存储 OIDC / SAML 签名私钥 |

## OIDC Provider

### 协议端点

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/oauth2/.well-known/openid-configuration` | 公开 | OIDC Discovery 元数据，返回所有端点的绝对地址 |
| `GET` | `/api/oauth2/jwks` | 公开 | 公钥 JWKS（active + 过渡中 verifying 密钥） |
| `GET` | `${FRONTEND_BASE_URL}/oauth2/authorize` | 浏览器 | 授权同意页；未登录跳转 `/login?redirect=...` |
| `GET` | `/api/oauth2/authorize/info` | 登录管理员 | 查询应用、Scope 与是否需要同意；支持 `nonce`、`prompt`、`max_age`、`login_hint` |
| `POST` | `/api/oauth2/authorize` | 登录管理员 | 确认授权并签发授权码；强制 PKCE S256 |
| `POST` | `/api/oauth2/token` | 客户端认证 / PKCE | 兑换 access token、refresh token（`offline_access`）与 `id_token`（`openid`） |
| `GET` | `/api/oauth2/userinfo` | Bearer access token | 返回 OIDC UserInfo claims，要求 `openid` scope |
| `POST` | `/api/oauth2/token/revoke` | 客户端认证 | RFC 7009 撤销 |
| `POST` | `/api/oauth2/token/introspect` | 客户端认证 | RFC 7662 自省 |
| `GET` | `/api/oauth2/logout` | 公开 | RP-Initiated Logout 入口，校验 `id_token_hint` / `post_logout_redirect_uri` 后跳转前端登出页 |
| `POST` | `/api/oauth2/logout/complete` | 一次性 ticket | 前端登出完成后消费 ticket，返回经校验的回跳地址 |
| `GET` | `/api/oauth2/signing-keys` | `system:oauth2-apps:view` | 查看签名密钥状态（不返回私钥） |
| `POST` | `/api/oauth2/signing-keys/rotate` | `system:oauth2-apps:manage` | 轮换签名密钥；旧密钥进入 verifying 过渡期 |

### 客户端要求

- 应用复用开放平台 `oauth2_clients` 注册；配置 `redirectUris`、`postLogoutRedirectUris`、`backchannelLogoutUri`、`allowedScopes`、`requireConsent`、`isPublic`、`grantTypes`。
- `authorization_code` 流程强制 PKCE S256；公开客户端无 `client_secret`，机密客户端使用 `client_secret`。
- Token / 自省 / 撤销支持 HTTP Basic（`client_secret_basic`）、表单 `client_secret_post` 与公开客户端 `none`。
- `response_type` 仅支持 `code`；`prompt` 支持 `none`、`login`、`consent`；`prompt=none` 不展示授权页，未登录返回 `login_required`，未同意返回 `consent_required`。
- `max_age` 按当前登录会话 `loginAt` 校验，超时要求重新登录。
- `client_credentials` 仅允许资源 scope，申请 `openid` / `profile` / `email` / `offline_access` / `roles` / `groups` / `tenant` 返回 `invalid_scope`。

### ID Token 与 Claims

- ID Token 使用 RSA 密钥签发，默认算法 `RS256`，头部带 `kid`；包含 `iss`、`sub`、`aud`、`iat`、`exp`、`auth_time`、`nonce`（请求有则回写）、`sid`（稳定 SSO 会话 ID）、`amr`。
- Access Token 继续使用 opaque token（数据库存 SHA-256 摘要），通过 `/userinfo` 或 `/token/introspect` 获取用户信息；refresh token 每次轮换，检测重放时撤销整个 token family。
- Scope 与 claims：
  - `openid`：`sub`，并可签发 ID Token
  - `profile`：`name`、`nickname`、`preferred_username`、`picture`
  - `email`：`email`（系统无邮箱验证状态时不返回 `email_verified`）
  - `roles`：用户启用角色编码，默认过滤平台保留角色 `super_admin`
  - `groups`：用户所在启用用户组编码
  - `tenant`：用户所属租户 `{ id, code, name }`（平台用户为 `null`）
  - `offline_access`：签发 refresh token

### 会话与登出

- 管理员登录会话维护稳定 `sessionId` 与 `authMethods`，refresh 轮换与切换租户视角保持 `sessionId` / `loginAt` 不变。
- `sid` = 当前登录会话 `sessionId`；`auth_time` = 登录会话 `loginAt`。
- RP-Initiated Logout：
  1. 浏览器访问 `/api/oauth2/logout`，校验 `id_token_hint`（验签、`iss`、`aud`）与 `post_logout_redirect_uri` 白名单；
  2. `post_logout_redirect_uri` 必须在客户端 `postLogoutRedirectUris` 精确匹配；
  3. 服务端生成 5 分钟一次性 logout ticket，跳转前端 `/oauth2/logout?ticket=...`；
  4. 前端注销浏览器内全部 Zenith 账号会话并清理令牌，调用 `POST /api/oauth2/logout/complete` 获取回跳地址后跳转。
- Back-Channel Logout：登出、管理员强制下线、会话并发挤出、改密撤销、用户/租户停用等会话失效事件按会话登记到 `oidc_backchannel_logout_deliveries`，立即投递一次并使用签名 `logout_token`（`aud`、`iss`、`sid`、`sub`、`events`）；失败按指数退避重试，最多 5 次，`attempts`、`nextRetryAt`、`lastError`、`deliveredAt` 持久化保留。系统定时任务 `oidc-backchannel-logout-delivery` 每分钟扫描到期任务并兜底重试。
- 签名密钥：启动自动生成 RSA 密钥与自签 X.509 证书；私钥使用 `FIELD_ENCRYPTION_KEY` AES-256-GCM 加密落库；轮换时旧密钥在过渡期内继续发布在 JWKS 与 SAML Metadata 中，已签发令牌/断言仍可验签；管理端“应用管理 → OIDC 签名密钥”可查看状态并轮换。

## SAML 2.0 IdP

### 协议端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/saml/idp/metadata` | IdP Metadata XML（EntityID、SSO/SLO 地址、签名证书） |
| `GET/POST` | `/api/saml/idp/sso` | AuthnRequest 入口（HTTP-Redirect / HTTP-POST），校验后跳转前端 `/saml/authorize?ticket=...` |
| `GET/POST` | `/api/saml/idp/slo` | LogoutRequest 入口，跳转前端 `/saml/logout?ticket=...` |
| `POST` | `/api/saml/idp/authorize` | 登录管理员 + 一次性 ticket，返回签名 SAML Response 与 ACS URL |
| `POST` | `/api/saml/idp/slo/respond` | 一次性 ticket，返回签名 LogoutResponse 与 SP SLO URL |

### 管理接口

- `/api/saml/idp/service-providers`（GET / POST）与 `/api/saml/idp/service-providers/{id}`（GET / PUT / DELETE）：管理外部 SP。
- `POST /api/saml/idp/service-providers/import-metadata`：导入 SP Metadata XML，自动解析 EntityID、AssertionConsumerService（优先 HTTP-POST 绑定）、SingleLogoutService 与 NameIDFormat；名称 / 编码可从表单覆盖，缺省按 EntityID 派生。
- `system:oauth2-apps:view` 可查看；`system:oauth2-apps:manage` 可新增 / 编辑 / 删除 / 导入。
- 管理端「系统管理 → 应用管理」提供「SAML 服务提供方」弹窗维护 SP，支持 XML 粘贴导入。
- SP 字段：名称、编码、SP EntityID（唯一）、ACS URL 列表（至少一个）、SLO URL、NameID 格式（`emailAddress` / `persistent` / `transient`）、可选属性映射、备注。

### SSO 行为

- 解析并校验 AuthnRequest：`ID`、`IssueInstant`（±15 分钟）、`Issuer` 必须命中已启用 SP 的 `entityId`、`Destination` 必须匹配 `/api/saml/idp/sso`、`AssertionConsumerServiceURL` 必须在 SP 的 `acsUrls` 列表中。
- 浏览器登录完成后自动提交 HTTP-POST 表单到 SP ACS URL，携带 `SAMLResponse` 与 `RelayState`。
- 签名 Assertion 使用当前 active RSA 密钥与 X.509 证书，签名算法 RSA-SHA256，支持 NameID 与属性：
  - 默认属性映射：`email`、`username`、`displayName`、`roles`、`groups`、`tenant`
  - 属性值来自当前用户的 profile / email / roles / groups / tenant claims
- 认证时间、`SessionIndex` 使用登录会话信息；signed assertion 由标准 SAML SP（如 `@node-saml/node-saml`）验证。
- SLO：校验 LogoutRequest 的 `Issuer` 与 SP，前端完成本地登出后返回签名 LogoutResponse 并自动 POST 到 SP 的 `sloUrl`。
- 一次性 ticket 存于 Redis（5 分钟有效，消费即删除），防止重放。
- IdP Metadata 与 JWKS 共享签名密钥与轮换机制，证书过期前可通过轮换接口生成新密钥并发布过渡证书。

## 关键数据表

| 表 | 用途 |
| --- | --- |
| `oauth2_clients` | OIDC / OAuth 客户端、回调与登出白名单、授权 scope、公开/机密类型 |
| `oauth2_authorization_codes` | 授权码摘要、PKCE、nonce、auth_time、session_id、amr |
| `oauth2_token_families` / `oauth2_tokens` | refresh 轮换族与令牌摘要、session_id 绑定 |
| `oidc_signing_keys` | 加密私钥、公钥 JWK、X.509 证书、active/verifying 状态与发布时间 |
| `oidc_backchannel_logout_deliveries` | Back-Channel Logout 持久化投递、重试次数、下次重试时间、最后错误与送达时间 |
| `saml_service_providers` | SAML SP EntityID、ACS/SLO 地址、NameID 格式、属性映射 |
