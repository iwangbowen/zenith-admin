/**
 * `react-dom/server` 惰性加载入口：开发态服务端渲染包体积大（~900KB 解析），
 * 仅在首次渲染主题 / 区块 / 小组件时加载，避免进入每次进程启动的模块图。
 */
import { createRequire } from 'node:module';
import type { ReactElement } from 'react';

const require = createRequire(import.meta.url);

type RenderToStaticMarkup = (typeof import('react-dom/server'))['renderToStaticMarkup'];
let renderer: RenderToStaticMarkup | null = null;

export function renderToStaticMarkup(element: ReactElement): string {
  renderer ??= (require('react-dom/server') as typeof import('react-dom/server')).renderToStaticMarkup;
  return renderer(element);
}
