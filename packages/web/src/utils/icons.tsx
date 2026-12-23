import type { LucideIcon } from 'lucide-react';
import React, { useSyncExternalStore } from 'react';

/**
 * 按名字渲染图标的平台能力（菜单 / 标签栏 / 面包屑 / 命令面板 / 工作流模板与自定义表单……）。
 *
 * 调用方只使用两个入口：`<DynamicIcon name />`（components/DynamicIcon.tsx，或函数形态 `renderLucideIcon`）与 `IconPicker`，
 * 后台启动并行获取内置菜单图标。自定义图标首次出现或打开图标选择器时加载全量表。
 * 订阅方在任一图标集合就绪后更新。
 *
 * 页面里 `import { X } from 'lucide-react'` 的静态按需图标不受影响（摇树成小子集）。
 */

type Registry = Record<string, LucideIcon>;

let menuIcons: Registry | null = null;
let menuPromise: Promise<void> | null = null;
let registry: Registry | null = null;
let allNames: string[] = [];
let loadPromise: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function notifyIconUpdate(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

function ensureMenuIcons(): Promise<void> {
  menuPromise ??= import('./builtin-menu-icons')
    .then((icons) => {
      menuIcons = icons;
      notifyIconUpdate();
    })
    .catch((error) => {
      menuPromise = null;
      throw error;
    });
  return menuPromise;
}

function isReactComponent(val: unknown): boolean {
  if (typeof val === 'function') return true;
  if (typeof val === 'object' && val !== null && '$$typeof' in val) return true;
  return false;
}

/** 触发（幂等）全量图标注册表加载 */
export function ensureLucideIcons(): Promise<void> {
  // 刻意从 CJS 构建产物加载（而非裸 'lucide-react'）：应用各处的静态按需导入
  // 解析到 ESM 入口并被摇树成小子集；若此处对同一 ESM 模块做命名空间动态导入，
  // 会强制保留全量导出，使首屏静态图中的 lucide chunk 膨胀回 ~600KB。
  // CJS 路径是独立模块实例，全量表只存在于本懒加载 chunk 中。
  // @ts-expect-error CJS 深路径无类型声明，运行时形状与 ESM 入口一致
  loadPromise ??= import('lucide-react/dist/cjs/lucide-react.js?zenith-catalog')
    .then((mod) => {
      const LucideIcons = ((mod as Record<string, unknown>).default ?? mod) as Record<string, unknown>;
      // lucide-react 图标使用 React.forwardRef 封装，typeof 为 'object' 而非 'function'
      // 过滤规则：大写字母开头、不以 Icon 结尾（避免 ActivityIcon / Activity 重复）
      registry = Object.fromEntries(
        Object.entries(LucideIcons).filter(
          ([key, val]) =>
            /^[A-Z]/.test(key) && !key.endsWith('Icon') && key !== 'createLucideIcon' && isReactComponent(val),
        ),
      ) as Registry;
      allNames = Object.keys(registry).sort((a, b) => a.localeCompare(b));
      notifyIconUpdate();
    })
    .catch((error) => {
      loadPromise = null;
      throw error;
    });
  return loadPromise;
}

export function warmMenuIcons(): void {
  void ensureMenuIcons().catch(() => {});
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** 两个图标集合分别就绪时触发订阅组件更新。 */
export function useLucideIconVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
}

/** 全部图标名（IconPicker 用）；未就绪时为空数组，就绪后自动重渲染 */
export function useAllIconNames(): string[] {
  useLucideIconVersion();
  void ensureLucideIcons().catch(() => {});
  return allNames;
}

/** 渲染指定名称的 lucide 图标；注册表未就绪（自动触发加载）或找不到时返回 null */
export function renderLucideIcon(name: string, size = 16): React.ReactElement | null {
  const icons = registry ?? menuIcons;
  const Icon = icons && Object.hasOwn(icons, name) ? icons[name] : undefined;
  if (!Icon) {
    if (!menuIcons && !registry) warmMenuIcons();
    else if (!registry) void ensureLucideIcons().catch(() => {});
    return null;
  }
  return React.createElement(Icon as React.ComponentType<{ size: number; strokeWidth?: number }>, {
    size,
    strokeWidth: 1.5,
  });
}
