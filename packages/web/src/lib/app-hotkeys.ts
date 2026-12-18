import { defineAppHotkeys } from '@tanstack/react-hotkeys';

/**
 * 应用快捷键目录（帮助面板 / 冲突检测 / 后续改键的统一来源）。
 *
 * 约定：
 * - 应用级快捷键必须先在 `app-hotkeys.ts` 声明，再通过 `useHotkey` / `useHotkeys` 绑定回调；
 *   组件内局部键盘交互（表格方向键、菜单导航、编辑器内部键位）不在这里登记。
 * - 未声明 `scope` 的项归属注册时最近的 `HotkeysProvider` 作用域：
 *   壳层快捷键在全局作用域，设计器 / 仿真 / 数据库管理等在各自页面作用域内注册。
 * - `options` 中声明跨平台行为默认值（输入保护、冲突策略），调用处可按需覆盖。
 */
export const appHotkeys = defineAppHotkeys({
  // ─── 全局壳层 ────────────────────────────────────────────────────────────
  'palette.toggle': {
    hotkey: 'Mod+K',
    meta: { name: '打开命令面板', group: '全局' },
  },
  'layout.toggleSidebar': {
    hotkey: 'Alt+S',
    meta: { name: '展开/折叠侧边栏', group: '全局' },
  },
  'layout.toggleContentFullscreen': {
    hotkey: 'Alt+C',
    meta: { name: '内容全屏/退出', group: '全局' },
  },
  'layout.lockScreen': {
    hotkey: 'Alt+L',
    meta: { name: '锁定屏幕（需开启锁屏功能）', group: '全局' },
  },
  'layout.exitContentFullscreen': {
    hotkey: 'Escape',
    meta: { name: '退出内容全屏', group: '全局' },
    // 多个 Escape 处理按条件并存（内容全屏 / 表格全屏 / 快捷聊天 / 文件管理），沿用各自原有的同时触发语义
    options: { conflictBehavior: 'allow' },
  },
  'tabs.switcher': {
    hotkey: 'Mod+Shift+A',
    meta: { name: '标签页切换', group: '多标签页' },
  },

  // ─── 文件管理 ────────────────────────────────────────────────────────────
  'fileManager.selectAll': {
    hotkey: 'Mod+A',
    scope: 'file-manager',
    meta: { name: '全选当前列表', group: '文件管理' },
  },
  'fileManager.copy': {
    hotkey: 'Mod+C',
    scope: 'file-manager',
    meta: { name: '复制选中项', group: '文件管理' },
  },
  'fileManager.cut': {
    hotkey: 'Mod+X',
    scope: 'file-manager',
    meta: { name: '剪切选中项', group: '文件管理' },
  },
  'fileManager.paste': {
    hotkey: 'Mod+V',
    scope: 'file-manager',
    meta: { name: '粘贴', group: '文件管理' },
  },
  'fileManager.delete': {
    hotkey: 'Delete',
    scope: 'file-manager',
    meta: { name: '删除选中项', group: '文件管理' },
  },
  'fileManager.rename': {
    hotkey: 'F2',
    scope: 'file-manager',
    meta: { name: '重命名', group: '文件管理' },
  },
  'fileManager.open': {
    hotkey: 'Enter',
    scope: 'file-manager',
    meta: { name: '打开 / 预览', group: '文件管理' },
  },
  'fileManager.goUp': {
    hotkey: 'Backspace',
    scope: 'file-manager',
    meta: { name: '返回上级目录', group: '文件管理' },
  },
  'fileManager.pathEdit': {
    hotkey: 'Mod+L',
    scope: 'file-manager',
    meta: { name: '路径直达', group: '文件管理' },
  },
  'fileManager.clearSelection': {
    hotkey: 'Escape',
    scope: 'file-manager',
    meta: { name: '清除选择', group: '文件管理' },
    options: { conflictBehavior: 'allow' },
  },

  // ─── 工作流设计器 ────────────────────────────────────────────────────────
  'workflowDesigner.undo': {
    hotkey: 'Mod+Z',
    scope: 'workflow-designer',
    meta: { name: '撤销', group: '工作流设计器' },
  },
  'workflowDesigner.redo': {
    hotkey: { default: 'Mod+Shift+Z', alternates: ['Mod+Y'] },
    scope: 'workflow-designer',
    meta: { name: '重做', group: '工作流设计器' },
  },

  // ─── 表单设计器 ──────────────────────────────────────────────────────────
  'formDesigner.undo': {
    hotkey: 'Mod+Z',
    scope: 'form-designer',
    meta: { name: '撤销', group: '表单设计器' },
  },
  'formDesigner.redo': {
    hotkey: { default: 'Mod+Shift+Z', alternates: ['Mod+Y'] },
    scope: 'form-designer',
    meta: { name: '重做', group: '表单设计器' },
  },
  'formDesigner.delete': {
    hotkey: 'Delete',
    scope: 'form-designer',
    meta: { name: '删除选中字段', group: '表单设计器' },
  },
  'formDesigner.copy': {
    hotkey: 'Mod+C',
    scope: 'form-designer',
    meta: { name: '复制字段', group: '表单设计器' },
  },
  'formDesigner.paste': {
    hotkey: 'Mod+V',
    scope: 'form-designer',
    meta: { name: '粘贴字段', group: '表单设计器' },
  },
  'formDesigner.prevField': {
    hotkey: 'ArrowUp',
    scope: 'form-designer',
    meta: { name: '选择上一个字段', group: '表单设计器' },
  },
  'formDesigner.nextField': {
    hotkey: 'ArrowDown',
    scope: 'form-designer',
    meta: { name: '选择下一个字段', group: '表单设计器' },
  },
  'formDesigner.clearSelection': {
    hotkey: 'Escape',
    scope: 'form-designer',
    meta: { name: '取消选中 / 关闭右键菜单', group: '表单设计器' },
    options: { conflictBehavior: 'allow' },
  },

  // ─── 仪表盘设计器 ────────────────────────────────────────────────────────
  'dashboardDesigner.save': {
    hotkey: 'Mod+S',
    scope: 'dashboard-designer',
    meta: { name: '保存仪表盘', group: '仪表盘设计器' },
  },

  // ─── 数据库管理 ──────────────────────────────────────────────────────────
  'dbAdmin.quickOpen': {
    hotkey: 'Mod+P',
    scope: 'db-admin',
    meta: { name: '快速打开表', group: '数据库管理' },
  },

  // ─── 流程仿真 ────────────────────────────────────────────────────────────
  'workflowSimulation.prev': {
    hotkey: 'ArrowLeft',
    scope: 'workflow-simulation',
    meta: { name: '上一步', group: '流程模拟' },
  },
  'workflowSimulation.next': {
    hotkey: 'ArrowRight',
    scope: 'workflow-simulation',
    meta: { name: '下一步', group: '流程模拟' },
  },
  'workflowSimulation.togglePlay': {
    hotkey: 'Space',
    scope: 'workflow-simulation',
    meta: { name: '播放/暂停', group: '流程模拟' },
  },
});

export type AppHotkeyId = keyof typeof appHotkeys;
