import { defineConfig } from 'vitest/config';

/**
 * web 包测试入口：app/mocks 双 project（③ Phase 1）。
 * project 实体拆为独立配置文件（vitest.app.config.ts / vitest.mocks.config.ts），
 * 以便根聚合配置（../../vitest.config.mts）可平铺引用——Vitest 不展开
 * 「glob 引用的 config 内再嵌 projects」。本文件在包内运行时等价展开两 project。
 */
export default defineConfig({
  test: {
    projects: ['./vitest.app.config.ts', './vitest.mocks.config.ts'],
  },
});
