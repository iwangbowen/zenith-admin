import { defineConfig } from 'vitest/config';

/**
 * web 包测试入口：app/mocks 双 project（③ Phase 1）。
 * project 实体拆为独立配置文件（vitest.app.config.ts / vitest.mocks.config.ts），
 * 由根聚合配置（../../vitest.config.mts）显式平铺登记，project 名保持 app/mocks；
 * 本文件在包内运行时等价展开两 project（`--project app` / `--project mocks`）。
 */
export default defineConfig({
  test: {
    projects: ['./vitest.app.config.ts', './vitest.mocks.config.ts'],
  },
});
