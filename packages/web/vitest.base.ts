import { fileURLToPath, URL } from 'node:url';
import type { UserConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * web 测试共享基座（app/mocks 两 project 共用）：vitest.app.config.ts 与 vitest.mocks.config.ts
 * 以 mergeConfig 合并本对象并覆盖 test.name/environment/include。实体配置拆成独立文件，
 * 由根聚合配置（../../vitest.config.mts）显式平铺登记，project 名保持 app/mocks。
 */
export const webTestBase: UserConfig = {
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // 纯逻辑测试不加载 Semi UI；提示交互由页面实测覆盖。
      {
        find: /^(?:\.\/|@\/utils\/)request-toast(?:\.tsx)?$/,
        replacement: fileURLToPath(new URL('./src/test-utils/request-toast-stub.ts', import.meta.url)),
      },
    ],
  },
  test: {
    globals: true,
    // Hook、异步请求与查询缓存测试需要完整的观察窗口。
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // 限制并发转译与模块加载的资源开销；需要调优时使用同口径的测试基准。
    // CI 的 4 核 runner 用 50% 避免超订。
    maxWorkers: process.env.CI ? '50%' : 8,
    // 显式写出默认值：vitest 5 会对未显式设置的 pool / isolate 打印性能提示。
    // 测试依赖顶层 vi.mock 与各自的模块图，保持进程隔离和 per-file 隔离。
    pool: 'forks',
    isolate: true,
    setupFiles: ['src/test-setup.ts'],
  },
};
