# OAuth 第三方登录

本文只描述管理后台第三方登录与账号绑定，不描述开放平台 OAuth2 授权服务器。

## 支持的 Provider

`packages/shared/src/identity` 中定义的管理端第三方登录 provider 为：

- `github`
- `dingtalk`
- `wechat_work`
- `feishu`

服务端适配器位于 `packages/server/src/lib/oauth/`，统一由 `OAuthService` 调用。

## 数据表

| 表 | 用途 |
| --- | --- |
| `oauth_configs` | provider 配置：`provider`、`client_id`、`client_secret`、`agent_id`、`corp_id`、`enabled`、`auto_link_by_email` |
| `user_oauth_accounts` | 用户第三方账号绑定：`user_id`、`provider`、`open_id`、`union_id`、昵称、头像、token 与原始信息 |

`oauth_configs.client_secret` 按明文落库；接口响应经 service 映射为 `******`。账号绑定表中的第三方 access token、refresh token 与原始响应也按字段保存。

## 登录与绑定接口

认证路由挂载在 `/api/auth/oauth`：

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/providers` | 公开 | 已启用且凭据配置完整、可发起登录的 provider key 列表（不含凭据），登录页与个人中心据此渲染入口 |
| `GET` | `/accounts` | 管理员 | 查询当前用户已绑定账号 |
| `GET` | `/{provider}` | 公开 | 生成登录授权地址，返回 `authUrl` 与一次性 `state` |
| `GET` | `/{provider}/bind` | 管理员 | 生成绑定第三方账号的授权地址，返回 `authUrl` 与一次性 `state`；`state` 绑定当前登录用户 |
| `POST` | `/{provider}/callback` | 公开 | 请求体 `{ code, state, deviceId? }`：校验 `state`、使用授权码换取第三方用户信息，返回登录结果或 `{ needBind: true, oauthInfo }` |
| `POST` | `/bind` | 管理员 | 请求体 `{ provider, code, state }`：校验绑定意图 `state` 并将第三方账号绑定到当前用户 |
| `DELETE` | `/unbind/{provider}` | 管理员 | 解除当前用户对该 provider 的绑定 |

`state` 由服务端签发并存入 Redis（10 分钟有效、单次消费，记录 provider、意图与发起用户）；前端在跳转前暂存于当前标签页 `sessionStorage`，回调时 URL 中的 `state` 必须与暂存值一致，再由服务端消费并核对 provider、意图与用户。登录意图的 `state` 不能用于绑定，绑定意图的 `state` 只能由发起者本人完成。回调必须同时提供授权码 `code` 与 `state`。

## 登录页展示规则

登录页「其他方式登录」只渲染 `GET /providers` 返回的 provider；列表为空、请求失败或后端不可达时整块不显示，不会出现点击后才提示「尚未配置」的入口。个人中心「第三方账号绑定」同样只列出已启用的 provider，已绑定但后来被停用的仍会列出以便解绑。在「系统设置 → OAuth 配置」中填写凭据并开启「启用」即生效。

## 配置接口

配置路由挂载在 `/api/oauth-config`：

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/` | `system:oauth-config:view` | 查询所有 provider 配置，密钥返回 `******` |
| `PUT` | `/{provider}` | `system:oauth-config:update` | 更新指定 provider 配置，含 `autoLinkByEmail`，记录操作日志 |

回调基地址由环境变量 `OAUTH_CALLBACK_BASE_URL` 决定，默认 `http://localhost:5373`。provider 回调地址格式为：

```text
${OAUTH_CALLBACK_BASE_URL}/oauth/callback/{provider}
```

## 登录签发与账号关联

- **已绑定账号**：回调命中已绑定账号后进入统一登录收口 `completeLoginWithMfa` → `finalizeLogin`，执行与密码登录相同的 MFA 策略、新设备风控、密码过期检查、会话并发控制、登录日志记录（`auth_protocol='oauth'`）与会话登记；命中 MFA 或会话并发策略时返回对应挑战，由登录页继续完成。
- **强制 MFA 引导**：MFA 模式为 `required` 且账号未绑定因子时，登录结果包含 `mfaRequired + enrollmentRequired`，通过 `POST /api/auth/mfa/enrollment/setup` 获取 TOTP 绑定信息，再经 `POST /api/auth/mfa/verify` 完成绑定并登录。
- **未绑定账号**：默认返回 `needBind`，用户先用密码登录并在个人中心完成绑定。只有 provider 配置显式开启 `autoLinkByEmail`（默认关闭），且满足以下全部条件才自动关联并登录：provider 断言邮箱已验证（GitHub 取 `/user/emails` 的 `verified`，企业提供方以通讯录为准）；邮箱在全库范围唯一命中且账号启用；目标账号不持有平台保留角色 `super_admin`。任一条件不满足均返回 `needBind`，不建立绑定关系。
- **解绑**：`DELETE /unbind/{provider}` 按当前用户与 provider 删除绑定关系，不影响其他用户。

## Provider 字段

| Provider | 关键配置 |
| --- | --- |
| GitHub | `clientId`、`clientSecret` |
| 钉钉 | `clientId`、`clientSecret`、可选 `corpId` |
| 企业微信 | `clientId`、`clientSecret`、`agentId`、`corpId` |
| 飞书 | `clientId`、`clientSecret` |

所有 provider 共享配置项：`enabled`（启用开关）与 `autoLinkByEmail`（邮箱自动关联开关，默认关闭）。

## 安全边界

- 未启用或未配置完整的 provider 不能发起授权，也不会出现在 `GET /providers` 结果与登录页入口中。
- 登录与绑定共用服务端一次性 `state` + 浏览器 `sessionStorage` 双侧校验；登录意图与绑定意图隔离，登录回调不能用于绑定，绑定回调只能由发起者本人完成。
- 绑定操作只关联当前登录用户的第三方账号，不替换当前会话；第三方登录不替代本地权限系统，登录成功后仍由角色、菜单、租户和 License 控制访问范围。
- 自动关联必须显式开启 `autoLinkByEmail` 且邮箱已验证、唯一命中、账号启用且非平台超管；平台超级管理员账号只能由本人在已登录态显式绑定，任何自动路径都不会接管。
