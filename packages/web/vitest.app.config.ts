import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import { webTestBase } from './vitest.base';

/** web app 测试 project（jsdom）：组件/Hook/页面测试，排除 mocks（由 mocks project 承担）。 */
export default defineConfig(
  mergeConfig(webTestBase, {
    test: {
      name: 'app',
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      exclude: [...configDefaults.exclude, 'src/mocks/**'],
      setupFiles: ['src/test-setup.ts'],
    },
  }),
);
