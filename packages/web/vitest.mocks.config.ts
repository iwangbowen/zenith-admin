import { defineConfig, mergeConfig } from 'vitest/config';
import { webTestBase } from './vitest.base';

/**
 * web mocks 测试 project（node）：handler 数据与解析逻辑测试。
 * 保持 per-file 模块隔离，避免模块级状态污染；本 project 可独立筛选运行（--project mocks）。
 */
export default defineConfig(
  mergeConfig(webTestBase, {
    test: {
      name: 'mocks',
      environment: 'node',
      include: ['src/mocks/**/*.test.{ts,tsx}'],
    },
  }),
);
