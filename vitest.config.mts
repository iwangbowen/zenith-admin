import { defineConfig } from 'vitest/config';

// 根配置只负责聚合各包的 vitest 项目（`npx vitest run` / `npx vitest -p @zenith/web`），
// 各包仍以自己的 vitest.config.ts 为准；被引用的配置文件不会继承此处任何选项。
// web 包内部分 app/mocks 双 project：Vitest 不展开「glob 引用的 config 内嵌 projects」，
// 故须在此平铺列出 web 的两个子配置（新增包时同步在此登记）。
export default defineConfig({
  test: {
    projects: [
      'packages/shared/vitest.config.ts',
      'packages/server/vitest.config.ts',
      'packages/web/vitest.app.config.ts',
      'packages/web/vitest.mocks.config.ts',
    ],
  },
});
