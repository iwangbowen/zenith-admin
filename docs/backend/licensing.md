# 功能授权

License 控制部署可用功能，租户套餐控制可分配的菜单范围，账号权限决定具体操作。功能键与标签来自 `packages/shared/src/licensing/constants.ts`，菜单授权根与签发预设来自同目录的 `feature-catalog.ts`。 [多租户](./multi-tenant.md)

## 功能登记与模式

`growth` 覆盖短链管理、渠道分析、营销活动和会员参与营销，`iot` 覆盖设备管理后台。签发时可从社区版、专业版或企业版预设选择功能，也可显式指定 `--features`。服务端按已签名载荷的 `features[]` 校验授权。

| `LICENSE_MODE` | 行为 |
| --- | --- |
| `off`（默认） | 跳过部署级 License 检查，仍执行身份和权限校验 |
| `warn` | 全部功能可用，未授权调用限流记录事件 |
| `required` | 未授权调用返回 403；授权失效时关闭增值功能，核心能力保持可用 |

在宽限期内原授权功能保持可用。受限模式的状态响应返回空的有效功能列表，
原 License 的功能列表仍保留用于查看签发内容。

## 页面生成授权文件

平台超级管理员可在「License 授权 → 生成授权文件」填写目标安装 ID、客户、版本预设、功能、有效天数、
宽限天数与配额，使用自行保管的 Ed25519 签发私钥下载 `.zenlic` 或复制文件内容。
版本只提供初始功能预设，实际授权仍以最终勾选的 `features[]` 为准。

签名在浏览器通过 Web Crypto 完成，需要 HTTPS 或 localhost 与支持 Ed25519 的浏览器。
私钥支持未加密的 PKCS8 Base64 和 `PRIVATE KEY` PEM；仅保存在本页签的组件状态中，
不进入表单提交、请求、持久化存储或会话回放。签发尝试结束、重置或切换页签后清空私钥。
生成的文件不会直接改变当前部署授权，仍需在目标部署的「激活」页签验证并安装。

签发方可继续使用 `packages/server/scripts/license-issue.ts --gen-keys` 生成自有密钥对，
将公钥配置到目标部署的 `LICENSE_ISSUER_PUBLIC_KEY`，保管私钥用于签发。目标安装 ID 默认带入当前部署的 ID，
向其他部署发证时应替换为该部署的 ID。签发密钥 ID 用于标识私钥；使用内置测试公钥的部署要求 `test-2026`。
页面和 CLI 复用同一套签发参数校验及载荷工厂，CLI 的原有离线签发方式继续可用。

## 新增模块

1. 在 `licensing/constants.ts` 登记功能键和中文标签，在 `feature-catalog.ts` 登记说明与 `menuRoots`。
   新顶层菜单必须属于某个授权根，或在 `CORE_MENU_ROOTS` 明确登记为核心并说明原因；
   新子菜单继承其根的分类。系统设置等核心容器中的授权子树可单独登记，授权根之间不能嵌套。
2. 在路由域声明默认分类，例如：

   ```ts
   export default defineRouteDomain({
     name: 'marketing',
     licensing: { feature: 'growth' },
     mounts: () => [
       [marketingCampaignContract.basePath, marketingCampaignsRoutes],
       [memberMarketingContract.basePath, memberMarketingRoutes],
     ],
   });
   ```

   新挂载会自动获得域的 License 门控。核心域使用 `licensing: { core: '基础能力的原因' }`；
   核心域中的授权子功能可在挂载上单独声明 `{ feature }`。
3. 在契约组默认值或操作上同步声明 `feature`，使独立挂载、操作元数据和契约路由保持一致。
   后台令牌操作在认证后经 guard 校验；会员 / 设备等非后台凭证操作显式声明 feature 时，
   在路由提供的凭证校验中间件之后执行门控。
4. 在 Shared 菜单 seed 登记入口。装配通过 `applyMenuFeatureKeys()` 从授权根派生页面的 `featureKey`，再由数据库 seed 写入。部署时同时检查签发载荷与租户套餐的分配范围。
5. 核对授权状态、后台矩阵以及 `required` 模式下实际菜单与接口的可用性。对于独立挂载的契约，还要验证契约门控。

## 明确豁免的入口

短链跳转、站点渲染、支付与微信回调、外部审批回调以及 IoT 设备接入等持续服务入口在挂载中声明 `{ licenseExempt: '原因' }`，继续执行各自的身份、签名或对象访问校验。营销管理、会员参与 API 与网盘外链按各自的功能授权执行门控。

## 防漏检查

- 菜单装配拒绝未分类的新顶层入口、不存在 / 重复 / 重叠的授权根、断开的父节点和未覆盖菜单。
- 路由域分类是必填字段，同时有运行时校验；新 API 自动继承授权，豁免原因不能为空。
- `app.contract.test.ts` 检查每个授权项都有实际挂载门控，防止只增加矩阵标签。
- License 模式、会员营销独立挂载和全局搜索过滤测试覆盖未授权拒绝、已授权放行和核心功能可用。

授权登记同时影响 Shared 菜单目录和 Server 装配。涉及新授权项或挂载边界时，运行 `pnpm run test:shared`、`pnpm run test:server` 与 `pnpm run lint`。 [后端测试](./testing.md)
