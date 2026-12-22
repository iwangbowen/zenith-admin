# Electron 桌面客户端

`packages/electron` 将 Web 产物装入桌面窗口，业务请求仍访问部署好的 Zenith Server。安装包构建使用仓库的 Node.js 和 pnpm 工具链。 [快速开始](./getting-started.md)

## 开发调试

先启动后端，再启动桌面调试。在两个终端分别运行下列命令。

```bash
pnpm run dev:server
```

```bash
pnpm run dev:electron
```

桌面脚本启动 Web dev server，使用 `tsc --watch` 监听主进程 TypeScript，并在 `http://localhost:5373` 可用后打开窗口。连接已有后端时，可在 Web 的开发环境文件中调整 `VITE_API_PROXY_TARGET`。

## 构建安装包

打包后管理后台从本地 `file://` 资源加载，使用相对静态路径与 TanStack Router Hash History（`createHashHistory`）。构建前在 `packages/web/.env.production.local` 配置部署标识，以及客户端可访问的 HTTP API 和 WebSocket 地址。基地址位于 `/api` 之前。

```dotenv
VITE_DEPLOYMENT_ID=zenith-desktop
VITE_API_BASE_URL=https://admin.example.com
VITE_WS_BASE_URL=wss://admin.example.com
```

| 根目录命令 | 产物 |
| --- | --- |
| `pnpm run build:electron` | 当前平台安装包 |
| `pnpm run build:electron:win` | Windows NSIS，x64 |
| `pnpm run build:electron:mac` | macOS dmg 和 zip，x64 / arm64 |
| `pnpm run build:electron:linux` | Linux AppImage，x64 |

根脚本用 `env VITE_ELECTRON=true` 构建 Web，再运行相应的 Electron 工作区脚本。PowerShell 下可以分步执行，以下以 Windows 为例。

```powershell
$env:VITE_ELECTRON = 'true'
pnpm --filter @zenith/web run build
if ($LASTEXITCODE -eq 0) {
  pnpm --filter @zenith/electron run build:win
}
Remove-Item Env:VITE_ELECTRON
```

安装包输出到仓库根目录的 `dist/electron/`，内置的 Web 文件位于安装资源的 `web/` 下。安装后使用目标环境验证登录与 WebSocket 连接。

## 配置在线升级

构建时可设置 `ZENITH_UPDATE_SERVER=https://admin.example.com`，由 electron-builder 写入安装包元数据。已安装客户端可以通过本机 `userData/update-config.json` 覆盖服务器地址和渠道。

```json
{
  "serverUrl": "https://admin.example.com",
  "channel": "stable"
}
```

客户端按本机配置、打包元数据、未打包时的环境变量依次取值。已打包客户端使用 HTTPS 更新服务器，托管制品需与该服务器同源。`channel` 可取 `stable`、`beta` 或 `internal`。打包运行后首次自动检查在启动约 15 秒后，之后每 4 小时检查一次，也可在客户端发起手动检查。

## 发布客户端版本

在「系统设置 → 系统运维 → 应用版本」中选择种子提供的 `zenith-desktop`，为目标渠道创建版本并上传对应平台的制品。

| 制品 | 用法 |
| --- | --- |
| 热更新包 `hotupdate` | 用 Electron 模式构建 Web，压缩 `packages/web/dist/` 的内容，让 `index.html` 位于 zip 根目录。客户端校验 SHA256，安全解压后提示重新加载 |
| 安装包 `installer` 与元数据 `metadata` | 上传 electron-builder 生成的安装包、feed 元数据和对应的 blockmap。客户端通过 generic feed 检查并安装壳更新 |
| 外链 `external` | 由系统浏览器打开 HTTPS 发布地址 |

Windows 在线壳更新使用签名的安装包，并通过 `ZENITH_WIN_PUBLISHER_NAME` 配置签名证书的 Subject Name，供客户端校验 Authenticode 发布者。macOS 自动更新使用签名的 zip，dmg 用于手动分发。

发布后，可在升级看板查看平台、下载和安装回执，也可对目标渠道配置灰度比例。 [应用版本与在线升级](../ops/app-releases.md)
