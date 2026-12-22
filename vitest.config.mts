import { defineConfig } from 'vitest/config';

// 根配置只负责聚合各包的 vitest 项目（`pnpm exec vitest run`；web 子项用
// `pnpm exec vitest run --project app` / `--project mocks` 筛选，包级过滤用
// `pnpm --filter @zenith/web run test`），各包仍以自己的 vitest.config.ts 为准；
// 被引用的配置文件不会继承此处任何选项。web 包内的 app/mocks 实体配置在此
// 平铺登记，project 名直接是 app/mocks（新增包时同步在此登记）。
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
