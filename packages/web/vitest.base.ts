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
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: true,
    css: true,
    // Hook、异步请求与查询缓存测试在并行构建时也需要完整的观察窗口。
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // 与 server 同理压住 worker 数：不设上限时 16 核默认起满 jsdom fork，与 build
    // （rolldown 全量转译）并行时会把 CPU 打满，导致 worker 启动超时。
    // CI 的 4 核 runner 用 50% 避免超订。
    maxWorkers: process.env.CI ? '50%' : 8,
    // 显式写出默认值：vitest 5 会对未显式设置的 pool / isolate 打印性能提示。
    // web 有 50+ 个测试文件依赖顶层 vi.mock 与各自独立的 jsdom，两项都不接受；
    // 实测 isolate:false 有 2 个 mocks 文件因模块级状态污染失败，故两 project 均保持隔离。
    pool: 'forks',
    isolate: true,
    // Semi 的 CJS 产物里直接 require CSS，node_modules 无法走原生加载，只能进
    // vite 管线逐模块转译+执行；隔离模式下每个测试文件的 worker 都要重复执行
    // 这几千个包装模块。esbuild 预打包本可压成单一 chunk（22 核实测全量
    // 288.6s→139.4s），但 Vitest 5 的 client 预打包有双平台回归：Windows 生成
    // Node ESM 加载器拒绝的原始 C:\ 路径，Linux 会把 Semi CJS 内 require 的 CSS
    // 外部化并报 ERR_UNKNOWN_FILE_EXTENSION。恢复前需在 Windows 与 Linux 同时验证。
    deps: {
      optimizer: {
        client: {
          enabled: false,
          include: ['@douyinfe/semi-ui', '@douyinfe/semi-icons', '@douyinfe/semi-illustrations', 'lucide-react'],
        },
      },
    },
  },
};
