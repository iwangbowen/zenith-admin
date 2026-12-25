# Redis 缓存与实时广播的租户隔离核查

本文记录对 `packages/server/src` 内全部 Redis key / 发布订阅使用的多租户核查结论。核心原则：

- **平台命名空间**：所有 key 均以 `REDIS_KEY_PREFIX`（默认 `zenith:`）开头，缓存管理只允许操作该命名空间。
- **租户作用域**：租户数据 key 必须在 key 上带租户段，或使用**全局唯一资源 ID / 随机令牌**且服务端按租户校验资源归属；
  用户名、手机号、名称、业务编码等仅在租户内唯一的自然键不得单独作为共享 Redis key。
- **实时广播**：租户级 WebSocket 事件必须走 `broadcastScoped(tenantId, message)` / `broadcastToTenant`，
  不得使用全量 `broadcast`；平台级事件走 `broadcastPlatform`，全局无租户事件才允许 `broadcast`。

租户段统一由 `lib/redis-key-scope.ts` 的 `redisTenantScope(tenantId)` 生成：`t:{tenantId}` 或 `t:platform`。

## 一、已带租户作用域的键

| 领域 | Key 模式 | 隔离方式 |
| --- | --- | --- |
| 管理员登录防护 | `{prefix}login_{attempt,sources,failures,burst,challenge}:t:{tenantId\|platform}:{username}` 等 | 用户名仅租户内唯一（`users_tenant_username_unique`），key 叠加租户段；登录、记录失败、清除、解锁、用户列表批量状态统一使用 `loginGuardAccountKey` |
| 幂等控制 | `{prefix}idempotency:{sha256(actor\|key)}` | actor 含有效租户：管理员 `u:{viewingTenantId ?? tenantId ?? platform}:{userId}`，会员 `m:{tenantId ?? platform}:{memberId}`，开放应用按全局唯一 `clientId` |
| 接口限流 | `{prefix}rl:{name}\|{identity}\|{spec}`、`rlban:*`、`rlstats:*` | 用户 / 会员 / 开放应用身份含有效租户；IP 类规则本身是全局来源维度 |
| ChatBI Token 配额 | `{prefix}report:chatbi:tokens:tenant:{tenantId\|platform}:{day}` | 租户维度显式入 key；用户维度按全局唯一 `userId` |
| 数据集结果 / 物化缓存 | `{prefix}report:dataset:{datasetId}:t:{tenantId}:{version}:{hash}`、`{prefix}report:matview:{datasetId}:t:{tenantId}:{version}` | 全局唯一 `datasetId` 后追加租户段；仍保留按 `datasetId:*` 前缀清理的能力 |
| 报表查询配额计数 | `{prefix}report:quota:{quotaId}:t:{tenantId}:{day}` | 配额行归属显式入 key |
| IoT 异常去抖 | `{prefix}iot:anomaly:t:{tenantId\|platform}:{deviceId}:{identifier}` | 修正了原先缺失 `REDIS_KEY_PREFIX` 的问题，并叠加租户段 |
| 公众号回调重放 | `{prefix}mp:callback:replay:t:{tenantId\|platform}:{accountId}:{timestamp}:{nonce}` | 修正了原先缺失 `REDIS_KEY_PREFIX` 的问题，并叠加租户段 |
| 公告 / 分析 / 客服 / IoT WebSocket | 发布订阅信封 `tenantBroadcast` + `tenantId`；本地连接按有效租户作用域索引投递 | 只投递到有效租户匹配的连接（平台超管切换至该租户视角时匹配其 `viewingTenantId`）；平台事件使用 `platformBroadcast` 只投递平台账号连接 |

## 二、按全局唯一 ID 或随机令牌隔离的键（无需额外 `tenantId` 段）

以下 key 的资源 ID 来自全局序列主键或高熵随机令牌，跨租户不会碰撞；访问资源时仍由服务端按租户 / ACL 校验：

| 领域 | Key 模式 | 隔离依据 |
| --- | --- | --- |
| 管理员 / 会员会话 | `session:{jti}`、`refresh:{jti}`、`blacklist:{jti}`、`user-sessions:{userId}`；`member-session:{jti}`、`member-refresh:{jti}`、`member-blacklist:{jti}`、`member-sessions:{memberId}` | `jti` 随机 UUID；`userId` / `memberId` 全局唯一；会话载荷与主体权威行校验租户 |
| 权限缓存 | `perm:access:{userId}`、`perm-generation`、`perm-generation:user:{userId}` | `userId` 全局唯一；权限按账号主体计算，切换租户视角不改变平台账号权限集合 |
| MFA / OAuth / SSO / 会话冲突临时态 | `mfa-challenge:*`、`oauth-state:*`、`session-conflict:*`、`idp-oidc-state:*`、`idp-saml-state:*`、`idp-saml-request:*`、`idp-saml-login-ticket:*`、`oidc:logout:*`、`saml:ticket:*`、`access-approval-mfa:{actorId}` | 随机一次性令牌或全局唯一用户 ID；载荷绑定租户 / 提供方并由回调校验 |
| AI | `ai:gen:{genId}:*`、`ai:gen:active:{conversationId}`、`ai:quota:{userId}:{day}`、`ai:req/err:{date}` | `genId` 随机、`conversationId` / `userId` 全局唯一；生成流接口校验 `meta.userId === currentUser.userId`；全局计数器仅平台观测 |
| 网盘 | `drive:share-session:{sha256(random)}`、`drive:share-session:download:{shareId}:...`、`drive:presence:{nodeId}` | 分享会话为高熵随机 token；`shareId` / `nodeId` 全局唯一；访问前按节点 ACL 与租户校验 |
| 文件存储 | `file-storage:cors:{scope}` | 平台级存储配置的 CORS 修改互斥锁，非租户数据；修正为使用 `REDIS_KEY_PREFIX` |
| 开放平台 | `openrl:{clientId}`、`opennonce:*`、`openquota-*:{clientId}...`、`opengw-*:{clientId}...` | `clientId` 全局唯一；开放平台应用记录与 scope 校验 |
| 公众号凭证 | `mp:access_token:{accountId}`、`mp:jsapi_ticket:{accountId}` | `accountId` 全局唯一；调用前校验公众号账号归属 |
| 短链 | `shortlink:code:{code}` | 数据库约束保证 `code` 全局唯一；解析后返回 `tenantId` 供后续事件归属 |
| 分析站点配额 | `analytics:quota:{siteId}:{day}` | `siteId` 全局唯一；站点归属经校验 |
| 工作流连接器熔断 / 限流 | `wfconn:{state}:{connectorId}`、`wfconn:rl:{connectorId}` | `connectorId` 全局唯一；连接器配置按租户管理 |
| 报表分享 / ChatBI 保存锁 | `report:share-session:{sha256(random)}`、`report:chatbi:save:{type}:{messageId}` | 分享会话随机 token；`messageId` 全局唯一且保存前校验归属 |
| 会员短信 / 验证码 | `member:smscode:{scene}:{phone}`、`member:smscode-interval:{phone}`、`member:smscode-attempts:{scene}:{phone}` | 会员为全局账号体系，手机号全局唯一（未删除会员的部分唯一索引）；不属于租户内自然键 |

## 三、平台级全局键

| 领域 | Key 模式 | 说明 |
| --- | --- | --- |
| CMS | `cms:page:*`、`cms:sitemap:*`、`cms:epoch:*`、`cms:captcha:*`、`cms:submit:*`、`cms:comment-like:*`、`cms:edit-lock:*`、`cms:hotwords:*`、`cms:pts:*`、`cms:scheduled-publish-lock`、`cms:theme-rebuild-lock`、`cms:telemetry:*`、`cms:ad-event-token:*` | CMS 定位为平台级全局模块，不参与租户隔离；键按 `siteId` / 内容 ID / 会员 ID 收敛 |
| 平台限流统计 / 告警 | `rlmetrics:*`、`rl-alert:*` | 平台级监控数据；对应接口已要求平台管理员权限 |
| WebSocket 全局消息 | 频道 `{prefix}ws:fanout`；全局信封 `broadcast`、`presence*`、`wsStats`、`user` / `token` / `close*`、`device` | 集群内部通道与全局控制帧；租户业务事件改用 `tenantBroadcast` / `platformBroadcast` |
| 平台缓存管理 | 对 `{prefix}*` 的扫描 / 删除 / 读取 | `/api/cache` 全部操作已标记 `platformOnly: 'multi-tenant'`，`/system/cache` 在租户导航隐藏；读取值也校验 key 必须在 `keyPrefix` 内，跨命名空间返回 403 |

## 四、实时广播核查与收口

此前以下业务使用全量 `broadcast`，导致其他租户管理员连接也能收到事件（即使部分载荷仅含 ID，仍属于跨租户事件面）：

- 公告发布 / 更新 / 删除（`announcement:new|updated|deleted`，平台 `/ all` 受众原先会广播给所有连接）→ 改为按公告 `tenantId` `broadcastScoped`；
- 分析实时刷新（`analytics:ingest`、`analytics:config-updated`）→ 改为按租户 `broadcastScoped`，并按租户分别节流；
- 公众号客服会话（`mp-kf:session-*`）→ 会话记录带 `tenantId`，按租户 `broadcastScoped`；
- IoT 遥测 / 影子 / 设备事件（`iot:telemetry|shadow|device-event`）→ `pushIotRealtime` 必传设备 `tenantId`，按租户广播；
- 平台客服消息（`channel:cs-message`）→ 改为 `broadcastPlatform`，只投递平台账号连接；
- 平台级全局频道 `channel:message` / `channel:message-retract` 与全局权限变更 `identity:permissions-changed` 保持全量广播（前者是平台所有已认证用户可见的全局运营频道，后者不含租户数据且需触发所有在线会话刷新权限）。

WS 连接升级时记录 `tenantScopeId = getEffectiveTenantId(payload)` 与 `platformScope = payload.tenantId === null`；
`tenantBroadcast` 只匹配有效租户，`platformBroadcast` 只匹配平台账号，连接断开时从索引清理。

## 五、本次修复清单

1. 新增 `redisTenantScope`，报表数据集缓存、物化缓存、查询配额计数加入租户段。
2. 管理员登录失败防护 key 加入租户段，修复不同租户同名用户名共享失败计数 / 验证码挑战。
3. 幂等与用户限流身份改用有效租户（含平台管理员 `viewingTenantId`）；会员幂等身份加入会员租户。
4. 修正三个遗漏 `REDIS_KEY_PREFIX` 的 key：`mp:callback:replay`、`iot:anomaly`、`file-storage:cors`。
5. `/api/cache` 全量契约操作增加 `platformOnly: 'multi-tenant'`，缓存读取值增加命名空间校验。
6. WebSocket Redis pub/sub 增加租户 / 平台作用域信封与连接索引，收口公告、分析、客服、IoT 广播。
7. 增加对应单测：登录防护租户键、Redis 租户作用域、缓存命名空间校验、平台页面 / 权限门禁、WS 租户广播隔离。

## 六、后续新增约束

- 新增租户业务 Redis key：优先使用全局唯一资源 ID；如 key 依赖租户内自然键或需要租户命名空间，必须使用 `redisTenantScope(tenantId)`，并保证读取路径能以相同租户重算 key。
- 新增租户业务 WebSocket 推送：禁止直接调用 `broadcast`，使用 `broadcastScoped`；平台专属模块使用 `broadcastPlatform`。
- 平台级新配置必须同时检查契约 `platformOnly`，避免平台全局表 / Redis 管理能力被租户角色获得。
