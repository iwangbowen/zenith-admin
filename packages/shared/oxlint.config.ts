import { defineConfig } from 'oxlint';

const partialRule = {
  selector: "CallExpression[callee.property.name='partial']",
  message:
    '禁止直接调用 .partial()：请改用 partialForUpdate()（core/validation），否则字段省略时会注入 .default() 并覆盖未提交的字段。',
};

export default defineConfig({
  plugins: ['eslint', 'typescript', 'import', 'promise', 'vitest'],
  jsPlugins: [{ name: 'eslint-js', specifier: 'oxlint-plugin-eslint' }],
  ignorePatterns: ['dist/**', 'node_modules/**'],
  env: { browser: true, node: true },
  rules: {
    'typescript/no-explicit-any': 'warn',
    'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    'eslint-js/no-restricted-syntax': ['error', partialRule],
    // promise 默认规则对 DOM/React 常用变量名 next / done 误报较多，其余规则保留；这里只关闭该条。
    'promise/no-callback-in-promise': 'off',
    'promise/no-multiple-resolved': 'error',
    'promise/no-return-wrap': 'error',
    'import/no-self-import': 'error',
    'import/no-absolute-path': 'error',
    'import/no-empty-named-blocks': 'error',
    // vitest 默认 correctness 规则误报/噪声较多（如 expect(actual, message)、beforeEach 内断言、mock 泛型等），
    // 这里只保留 .only / .skip 防护，其余按需再逐步评估。
    'vitest/no-focused-tests': 'error',
    'vitest/no-disabled-tests': 'warn',
    'vitest/require-mock-type-parameters': 'off',
    'vitest/no-conditional-expect': 'off',
    'vitest/require-to-throw-message': 'off',
    'vitest/expect-expect': 'off',
    'vitest/valid-expect': 'off',
    'vitest/no-standalone-expect': 'off',
    'vitest/valid-describe-callback': 'off',
  },
  overrides: [
    {
      // 种子数据只服务于 db/seed.ts 与 MSW mock，不应进入生产依赖图。
      // 域代码一旦引用 seed，消费方 import 任意域都会把整棵种子树拉进 bundle。
      files: ['src/**/*.ts'],
      excludeFiles: ['src/seed/**', 'src/**/*.test.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['**/seed', '**/seed/*', '@zenith/shared/seed', '@zenith/shared/seed/*'],
                message: '业务域不得引用 seed：种子数据只服务于 db/seed.ts 与 MSW mock，不应进入生产依赖图。',
              },
            ],
          },
        ],
      },
    },
    // 契约积木纪律（constraints.md → Shared 层「契约积木」）：查询串里的标准时间范围与关联 ID 只用 core/api-schemas 的积木。
    {
      files: ['src/*/contracts/**/*.ts'],
      excludeFiles: ['src/**/*.test.ts'],
      rules: {
        'eslint-js/no-restricted-syntax': [
          'error',
          partialRule,
          {
            selector: "Property[key.name=/^(startTime|endTime)$/] > CallExpression[callee.name='dateRangeBound']",
            message:
              "标准 startTime / endTime 范围端点请展开 ...dateRangeQuery('作用的时间字段')（core/api-schemas）；只有 startAt / dateStart 等非标准键名才逐个写 dateRangeBound。",
          },
          {
            selector:
              "Property[key.name=/Id$/] > CallExpression[callee.property.name='optional'][callee.object.callee.property.name='positive'][callee.object.callee.object.callee.property.name='int']",
            message:
              '查询串里的关联 ID 筛选请用 idQuery(description?)（core/api-schemas），不要逐个写 z.coerce.number().int().positive().optional()。',
          },
          {
            selector:
              "Property[key.name=/Id$/] > CallExpression[callee.property.name='optional'][callee.object.callee.property.name='int'][callee.object.callee.object.callee.property.name='number'][callee.object.callee.object.callee.object.property.name='coerce']",
            message:
              '查询串里的关联 ID 筛选请用 idQuery(description?)（core/api-schemas），不要写 z.coerce.number().int().optional()——前端筛选控件与 Mock 过滤都靠它的 x-filter 语义。',
          },
          {
            selector:
              "Property[key.name=/Id$/] > CallExpression[callee.property.name='positive'][callee.object.callee.property.name='int'][callee.object.callee.object.callee.property.name='number'][callee.object.callee.object.callee.object.property.name='coerce']",
            message:
              '查询串里必填的切分维度（siteId / applicationId）请用 requiredIdQuery(description?)（core/api-schemas），不要写 z.coerce.number().int().positive()。',
          },
          {
            selector:
              "Property[key.name='keyword'] > CallExpression[callee.property.name='optional'][callee.object.callee.property.name='string'][callee.object.callee.object.name='z']",
            message:
              "列表查询的关键字参数请用 keywordQuery('X / Y', { max? })（core/api-schemas），不要直写 z.string().optional()。",
          },
          {
            selector:
              "Property[key.name='keyword'] > CallExpression[callee.property.name='optional'][callee.object.callee.property.name='max'][callee.object.callee.object.callee.property.name='string']",
            message:
              "带长度上限的关键字参数请用 keywordQuery('X / Y', { max: N })（core/api-schemas），不要直写 z.string().max(N).optional()。",
          },
          {
            selector:
              "Property[key.name='keyword'] > CallExpression[callee.property.name='meta'][callee.object.callee.property.name='optional'][callee.object.callee.object.callee.property.name='string'][callee.object.callee.object.callee.object.name='z']",
            message:
              "列表查询的关键字参数请用 keywordQuery('X / Y')（core/api-schemas），不要直写 z.string().optional().meta({ description })。",
          },
          {
            selector:
              "CallExpression[callee.property.name='meta'] > CallExpression.callee > MemberExpression > CallExpression[callee.name=/^(queryEnum|queryBool|keywordQuery|idQuery)$/]",
            message:
              '不要在 queryEnum / queryBool / keywordQuery / idQuery 之后再链 .meta()（会覆盖积木写入的 x-filter 语义）：描述请通过积木的 options.description 传入。',
          },
        ],
      },
    },
  ],
});
