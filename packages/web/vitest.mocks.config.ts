import { defineConfig, mergeConfig } from 'vitest/config';
import { webTestBase } from './vitest.base';

/**
 * web mocks 测试 project：handler 数据层测试。
 * 实测纯 node 环境不可行（Semi CJS 图标等依赖在 node 下无法转译，SyntaxError），
 * isolate:false 亦有 2 个文件因模块级状态污染失败，故与 app 同用 jsdom+隔离，
 * 本 project 的实际收益是可独立筛选运行（--project mocks）与后续分流空间。
 */
export default defineConfig(
  mergeConfig(webTestBase, {
    test: {
      name: 'mocks',
      environment: 'jsdom',
      include: ['src/mocks/**/*.test.{ts,tsx}'],
      setupFiles: ['src/test-setup.ts'],
    },
  }),
);
