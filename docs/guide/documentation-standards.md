# 文档维护规范

文档站用于指导读者使用当前版本。页面中的命令、入口、配置、权限和能力范围应能在仓库中找到对应实现。

## 内容放在哪里

| 内容 | 维护位置 |
| --- | --- |
| 启动、构建、部署和维护步骤 | `docs/guide/`，从「开始使用」进入 |
| 技术契约、架构和工程专题 | `docs/backend/`、`docs/frontend/`，稳定的系统边界见根 `AGENTS.md` |
| 功能与使用方式 | `docs/product/` 与业务域目录，如 `docs/cms/`、`docs/workflow/` |
| 实现约束和开发模板 | `.agents/skills/zenith/`，文档站链接到相应的权威入口 |
| 按版本记录的变化 | `docs/changelog/index.md`，用于生成 GitHub Release Notes |

## 写作与导航

- 从读者要完成的任务安排小节。操作步骤给出命令的执行目录、前置配置、预期产物和检查入口。
- 命令和默认值对照根与工作区的 `package.json`、环境变量模板、Vite 配置、Docker 和 GitHub Actions。业务功能对照路由、共享契约、菜单种子、页面与 Service。
- 使用站内相对 Markdown 链接指向主题的权威页面，让本地和 Pages 子路径构建使用同一套链接。
- 增删或调整页面时，同步更新 `docs/.vitepress/config.mts` 中的导航，并检查总览、相关页面和外部入口使用的路径与标题锚点。
- 操作指南描述当前的使用方式。需要保留的版本背景归入发布记录。

## 提交前检查

在仓库根目录执行文档构建，查看链接检查及页面渲染结果。

```bash
pnpm run docs:build
```

需要本地预览时执行 `pnpm run docs:dev`，默认端口 `4177`。涉及命令、配置或菜单的改动，按页面描述再核对实际脚本、入口和参数。自动发布范围与触发条件见[项目维护](./contributing.md)。
