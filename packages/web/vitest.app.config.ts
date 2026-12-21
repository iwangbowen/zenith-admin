import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import { webTestBase } from './vitest.base';

/** web app 测试 project（node）：纯逻辑、数据转换与请求边界测试，排除 mocks（由 mocks project 承担）。 */
export default defineConfig(
  mergeConfig(webTestBase, {
    test: {
      name: 'app',
      environment: 'node',
      include: ['src/**/*.test.{ts,tsx}'],
      exclude: [...configDefaults.exclude, 'src/mocks/**'],
    },
  }),
);
