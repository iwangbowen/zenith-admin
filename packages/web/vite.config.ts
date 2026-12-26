import { fileURLToPath, URL } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileViewerRenderers } from '@file-viewer/vite-plugin';
import { VitePWA } from 'vite-plugin-pwa';
import entriesManifest from './entries.json' with { type: 'json' };
import { builtinMenuIconPlugin } from './scripts/builtin-menu-icon-plugin.mjs';

/**
 * 三个 SPA 入口的内容安全策略（构建期注入 <meta http-equiv="Content-Security-Policy">）。
 *
 * - 生产构建没有内联脚本（Vite 只输出 <script type="module" src>），因此 script-src 不放行
 *   'unsafe-inline'：注入型 <script> / 事件属性 / javascript: 一律不执行；'unsafe-eval' 与
 *   'wasm-unsafe-eval' 保留给文档预览、公式等运行时编译的库；Monaco 编辑器从 jsDelivr 按需加载。
 * - 样式允许内联（Semi UI / ECharts / 富文本大量使用 style 属性）。
 * - 图片 / 媒体 / 字体 / 连接 / 子框架允许任意来源：报表 iframe 组件、地图瓦片、外部图片、
 *   自定义 API 数据源都是产品能力，白名单由各自的业务校验（如 http(s)-only）负责。
 * - frame-ancestors 只能由响应头下发（docker/nginx.conf），meta 无法表达。
 * - 开发服务器（React Fast Refresh 需要内联脚本）与 Electron（file:// 源）不注入。
 */
const SPA_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'font-src * data:',
  'connect-src *',
  'frame-src *',
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function cspMetaPlugin(): Plugin {
  return {
    name: 'zenith-csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: SPA_CSP },
          injectTo: 'head-prepend',
        },
      ],
    },
  };
}

/**
 * 构建入口：各 SPA 独立构建（同一 dist、不同 assetsDir），由 `scripts/build.mjs` 顺序驱动。
 * 原因：rolldown 的 `$initial`（入口静态闭包）标签对「任一用户入口」取并集，多入口共建时
 * 后台入口的关键路径会混入会员 / 审批入口的模块，且每个共享模块的「入口集合」都掺进几十个懒加载页面，
 * 关键路径无法收敛成少数几个 chunk。管理后台、C 端会员、移动审批面向三类用户，跨入口共享 chunk 收益≈0。
 * 未设置 ZENITH_WEB_ENTRY 时保留多入口共建（dev server 与直接 `vite build` 仍可用）。
 *
 * 入口清单的唯一来源是 `entries.json`（build.mjs / bundle-analyze.mjs 同样读取它）；新增入口只需在那里加一行。
 */
const ENTRY_INPUTS = entriesManifest.entries as Record<string, { input: string; assetsDir: string }>;
type BuildEntry = keyof typeof ENTRY_INPUTS;
/** 第一个入口负责清空 dist，其余入口追加写入 */
const FIRST_ENTRY = Object.keys(ENTRY_INPUTS)[0];
// renderer-geo 固定了较旧的 MapLibre；统一使用 web 的直接依赖，避免重复打包两个完整地图引擎。
const maplibreRoot = dirname(createRequire(import.meta.url).resolve('maplibre-gl/package.json'));
// MDX and acorn-jsx import Acorn through different module formats. Use one parser in the browser bundle.
const acornEsm = fileURLToPath(import.meta.resolve('acorn'));

function resolveBuildEntry(): BuildEntry | null {
  const raw = process.env.ZENITH_WEB_ENTRY;
  if (!raw) return null;
  if (raw in ENTRY_INPUTS) return raw as BuildEntry;
  throw new Error(`ZENITH_WEB_ENTRY 只能是 ${Object.keys(ENTRY_INPUTS).join(' / ')}，收到：${raw}`);
}

/**
 * 重型且自洽的第三方库：各自独立成 chunk，只被懒加载页面按需拉取，长期缓存互不干扰。
 * 判定：单库 > 150KB、内部无对 Semi / 应用代码的反向依赖。d3 单列一组，供 xyflow / vchart / mermaid 共享。
 */
const HEAVY_LIBRARIES: Array<[name: string, test: RegExp]> = [
  ['univerjs', /node_modules[\\/]@univerjs[\\/]/],
  ['monaco', /node_modules[\\/](?:monaco-editor|@monaco-editor)[\\/]/],
  ['xterm', /node_modules[\\/]@xterm[\\/]/],
  ['visactor', /node_modules[\\/]@visactor[\\/]/],
  ['maplibre', /node_modules[\\/]maplibre-gl[\\/]/],
  [
    'mermaid',
    /node_modules[\\/](?:mermaid|@mermaid-js|cytoscape[^\\/]*|cose-base|layout-base|dagre-d3-es|khroma|elkjs)[\\/]/,
  ],
  ['d3', /node_modules[\\/](?:d3|d3-[^\\/]+|internmap|delaunator|robust-predicates)[\\/]/],
  ['embedpdf', /node_modules[\\/]@embedpdf[\\/]/],
  ['wangeditor', /node_modules[\\/]@wangeditor[\\/]/],
  ['rrweb', /node_modules[\\/](?:rrweb|rrweb-player|@rrweb)[\\/]/],
  ['emoji', /node_modules[\\/](?:emoji-mart|@emoji-mart)[\\/]/],
  ['heic2any', /node_modules[\\/]heic2any[\\/]/],
  ['exceljs', /node_modules[\\/](?:exceljs|@styled[\\/]exceljs)[\\/]/],
  // Keep format engines independent; grouping all @file-viewer modules defeats their dynamic imports.
  // URL imports only expose asset paths and can be used before their renderer is loaded.
  ...[
    'core',
    'react',
    'renderer-word',
    'renderer-spreadsheet',
    'renderer-ofd',
    'renderer-email',
    'renderer-mindmap',
    'renderer-drawing',
    'renderer-data',
    'renderer-geo',
    'renderer-text',
    'renderer-archive',
    'renderer-presentation',
    'renderer-ppt',
    'renderer-pptx',
    'doc',
    'docx',
    'ppt',
    'pptx',
    'capability-mermaid',
  ].map((name): [string, RegExp] => [
    `file-viewer-${name}`,
    new RegExp(String.raw`node_modules[\\/]@file-viewer[\\/]${name}[\\/](?!.*\?url(?:&|$))`),
  ]),
  ['xyflow', /node_modules[\\/](?:@xyflow|dagre)[\\/]/],
  ['lottie', /node_modules[\\/]lottie-web[\\/]/],
  ['lunar', /node_modules[\\/]lunar-typescript[\\/]/],
  ['sql-formatter', /node_modules[\\/]sql-formatter[\\/]/],
  ['pinyin', /node_modules[\\/]pinyin-pro[\\/]/],
  ['unicode-regex', /node_modules[\\/]unicode-regex[\\/]/],
  ['semi-illustrations', /node_modules[\\/]@douyinfe[\\/]semi-illustrations[\\/]/],
  ['semi-json-viewer', /node_modules[\\/]@douyinfe[\\/]semi-json-viewer-core[\\/]/],
];

const APP_SOURCE = /[\\/]packages[\\/](?:web|shared|analytics-sdk)[\\/]src[\\/]/;
// Web 公共层与 Shared 契约保持单向依赖：把 schema、枚举和消费它们的 hooks 强行混组，
// 会制造跨 chunk 初始化环。Shared 高复用模块单独成组；组件的重型依赖也不进入此组。
// 例外 DateTimeText：它依赖 hooks/utils（本组）且被 utils/table-columns 反向引用，独立成 chunk 必与本组互引成环
// （scripts/check-chunk-cycles.mjs 检出），故并入本组。approval 入口的 approval-ui 组优先级更高，
// 其 test 必须排除 DateTimeText，否则会把本应进入 app-shared 的模块截胡、重新制造环。
const APP_SHARED_LOGIC =
  /[\\/]packages[\\/]analytics-sdk[\\/]src[\\/]|[\\/]packages[\\/]web[\\/]src[\\/](?:hooks|lib|utils|providers|config)[\\/.]|[\\/]packages[\\/]web[\\/]src[\\/]components[\\/]DateTimeText\.tsx$/;
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // 仅用于 Vite dev server 代理目标，不会暴露到客户端
  // 浏览器 OTLP 代理目标（同源 /otel → Collector），避免在浏览器暴露内网地址与凭证
  const otelTarget = env.VITE_OTEL_PROXY_TARGET || 'http://127.0.0.1:4318';
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:3300';
  const port = Number(env.VITE_PORT) || 5373;
  const deploymentId = (env.VITE_DEPLOYMENT_ID || (mode === 'development' ? 'local' : '')).trim();
  // 部署标识只在构建时烘焙进产物；preview / dev-server 直接起服务，不强制要求
  if (command === 'build' && !deploymentId) {
    throw new Error('生产构建必须设置唯一的 VITE_DEPLOYMENT_ID');
  }
  if (deploymentId && !/^[a-z][a-z0-9_-]*$/.test(deploymentId)) {
    throw new Error(`VITE_DEPLOYMENT_ID 格式无效：${deploymentId}`);
  }
  // GitHub Pages 部署时通过环境变量注入 base 路径（如 /zenith-admin/）
  // Electron 模式下使用相对路径（./ 针对 file:// 协议）
  const isElectron = env.VITE_ELECTRON === 'true';
  const rawBase = isElectron ? './' : env.VITE_BASE_URL || '/';
  // 统一保证尾斜杠，供 manifest 等手动拼接场景使用（Vite 内部也会做同样的规范化）
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const swBasePath = base.startsWith('/') ? base : '/';
  const swApiPrefix = `${swBasePath}api/`;
  const swApiPattern = new RegExp(`^${swApiPrefix.replaceAll('/', '\\/')}`);
  // 使用 esnext 目标（React 19 要求现代浏览器）
  const buildTarget = 'esnext';

  const entry = resolveBuildEntry();
  const pwaEnabled = env.VITE_PWA_ENABLED === 'true';
  const appVersion = env.VITE_APP_VERSION || process.env.npm_package_version || 'dev';

  return {
    base,
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    },
    plugins: [
      builtinMenuIconPlugin(),
      fileViewerRenderers({
        // Presentation 和 Archive 在 FileViewerPreviewPanel 里显式注册。
        // Presentation 的 worker 仍走 `?url` 产物；Archive 的 worker/wasm 改放
        // public/vendor/libarchive（原样下发、与 wasm 同目录，渲染器只配 workerUrl
        // 即走直链 Worker；放 public/file-viewer 下会被 .gitignore 忽略）。
        // 两处都不进 copyAssets，避免与上述产物重复分发；
        // `libarchive.js` 升级后记得同步重拷那两个文件。
        formats: [
          'word',
          'spreadsheet',
          'ofd',
          'email',
          'xmind',
          'mermaid',
          'drawio',
          'dio',
          'excalidraw',
          'plantuml',
          'puml',
          'data',
          'geo',
          'text',
        ],
        inject: false,
        copyAssets: { baseDir: 'file-viewer', mode: 'both' },
        chunkStrategy: 'none',
        stabilizeInteropChunks: false,
      }),
      react({ compiler: true }),
      ...(isElectron ? [] : [cspMetaPlugin()]),
      ...(pwaEnabled
        ? [
            VitePWA({
              registerType: 'autoUpdate',
              scope: base,
              // 预缓存 Vite 构建产物中的静态资源
              includeAssets: ['favicon.svg', 'icons/*.png'],
              manifest: {
                name: env.VITE_APP_TITLE || 'Zenith Admin',
                short_name: env.VITE_APP_SHORT_NAME || 'Zenith',
                description: env.VITE_APP_DESCRIPTION || '企业级后台管理系统',
                theme_color: env.VITE_APP_THEME_COLOR || '#2563eb',
                background_color: '#ffffff',
                display: 'standalone',
                // 手写的 manifest 字段不会被 Vite base 自动改写，子路径部署时需显式拼接
                start_url: base,
                scope: base,
                lang: 'zh-CN',
                // 图标为透明底、仅含 logo 本体，不满足 maskable 的满版安全区要求，故只声明 any：
                // Android 安装时由系统在白底上加边距合成自适应图标
                icons: [
                  { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
                  { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
                ],
              },
              workbox: {
                cacheId: `zenith-${deploymentId}`,
                // 只缓存静态资源（JS/CSS/字体/图片），API 请求完全走网络
                globPatterns: ['**/*.{js,css,woff2,png,svg,ico}'],
                // 超大懒加载文档引擎（univerjs/rtf 等）超过 workbox 2MiB 上限，排除出预缓存，按需经网络加载
                // 预缓存只保留应用壳与轻量路由资源；文档引擎/图表/地图/编辑器/播放器等重库按需网络加载，
                // 避免 Service Worker 首次安装预下载几十 MB 资源。
                globIgnores: [
                  '**/vendor-univerjs-*',
                  '**/vendor-rtf.js-*',
                  '**/vendor-file-viewer-*.js',
                  '**/file-viewer/**',
                  '**/mockServiceWorker.js',
                  '**/registerSW.js',
                  '**/vendor-embedpdf-*.js',
                  '**/vendor-visactor-*.js',
                  '**/vendor-heic2any-*.js',
                  '**/vendor-maplibre-*.js',
                  '**/vendor-rrweb-*.js',
                  '**/vendor-wangeditor-*.js',
                  '**/vendor-xterm-*.js',
                  '**/vendor-mermaid-*.js',
                  '**/vendor-monaco-*.js',
                  '**/vendor-emoji-*.js',
                  '**/vendor-exceljs-*.js',
                  '**/vendor-xyflow-*.js',
                  '**/vendor-lottie-*.js',
                  '**/vendor-lunar-*.js',
                  '**/vendor-sql-formatter-*.js',
                  '**/vendor-pinyin-*.js',
                  '**/vendor-unicode-regex-*.js',
                  '**/vendor-semi-illustrations-*.js',
                  '**/vendor-semi-json-viewer-*.js',
                  '**/*.worker-*.js',
                ],
                maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
                // API 请求不缓存，保证数据实时性
                navigateFallback: 'index.html',
                navigateFallbackDenylist: [swApiPattern],
                runtimeCaching: [
                  {
                    // API 请求：Network Only（不缓存）
                    urlPattern: swApiPattern,
                    handler: 'NetworkOnly',
                  },
                ],
              },
              devOptions: {
                // 开发模式下也启用 Service Worker（方便调试）
                enabled: false,
              },
            }),
          ]
        : []),
    ],
    resolve: {
      // 文件预览各渲染器固定了 DOMPurify patch 版本，构建统一走 Web 的直接依赖。
      dedupe: ['dompurify'],
      alias: [
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
        { find: 'maplibre-gl', replacement: maplibreRoot },
        { find: /^acorn$/, replacement: acornEsm },
        // 精确匹配裸导入 '@douyinfe/semi-ui' → 本地无副作用影子 barrel（见该文件头部说明）：
        // 官方 barrel 被声明为 sideEffect，全量 re-export 无法摇树，
        // aiChatDialogue/MarkdownRender 等重组件会被拖进首屏（~550KB gzip）。
        // 子路径导入（lib/es/*、react19-adapter）不受影响。
        {
          find: /^@douyinfe\/semi-ui$/,
          replacement: fileURLToPath(new URL('./src/lib/semi-ui-barrel.ts', import.meta.url)),
        },
      ],
    },
    build: {
      // sourcemap 默认关闭（正常发布构建不生成 map）；ZENITH_ANALYZE=1 时输出 hidden map 供 CI 归因
      // （bundle-analyze 的 attribute() 依赖它，无 map 时体积退化无法定位到包/页面）。
      // 注意 hidden 只去掉 sourceMappingURL 注释，map 文件仍在 dist 内；发布构建不得设置该变量。
      sourcemap: process.env.ZENITH_ANALYZE === '1' ? 'hidden' : false,
      ...(buildTarget ? { target: buildTarget } : {}),
      chunkSizeWarningLimit: 900,
      assetsDir: entry ? ENTRY_INPUTS[entry].assetsDir : 'assets',
      // 文件类型图标（src/assets/file-icons/*.svg，构建期生成）绝不内联：它们经 import.meta.glob('?url') 被 FileTypeIcon
      // 全量引用，默认 4KB 以下内联成 data URL 会把 215 个图标（≈700KB raw）塞进 app-shared 并随壳层加载；
      // 保持独立文件后模块里只剩 URL 字符串，图标本体按可见类型逐个下载、走 immutable 缓存
      assetsInlineLimit: (filePath: string) => (/[\\/]assets[\\/]file-icons[\\/]/.test(filePath) ? false : undefined),
      // 多入口分多次构建写入同一 dist：只有第一个入口清空目录，由 scripts/build.mjs 控制顺序
      emptyOutDir: entry === null || entry === FIRST_ENTRY,
      rollupOptions: {
        // 影子 barrel（semi-ui-barrel.ts）是纯 re-export，但 @zenith/web 未声明
        // package.json#sideEffects，源码文件默认被视为有副作用、无法摇树；
        // 此处精确豁免该文件（返回 undefined 的模块走默认判定）。
        treeshake: {
          moduleSideEffects: (id: string): boolean | undefined =>
            id.replaceAll('\\', '/').endsWith('/src/lib/semi-ui-barrel.ts') ? false : undefined,
        },
        input: entry
          ? { [entry]: fileURLToPath(new URL(`./${ENTRY_INPUTS[entry].input}`, import.meta.url)) }
          : Object.fromEntries(
              (Object.keys(ENTRY_INPUTS) as BuildEntry[]).map((key) => [
                key,
                fileURLToPath(new URL(`./${ENTRY_INPUTS[key].input}`, import.meta.url)),
              ]),
            ),
        output: {
          /**
           * 静态资源（字体 / wasm / 图片 / CSS）各入口共用 `assets/`：文件名含内容 hash，相同内容在各入口构建中
           * 得到相同文件名，落到同一目录即只保留一份。JS chunk 仍按入口分目录（`assetsDir`），互不干扰。
           */
          assetFileNames: 'assets/[name]-[hash][extname]',
          /**
           * 三层分包（rolldown 原生 codeSplitting.groups，分组指派是权威的）：
           *
           * ① 关键路径层 `initial-*`：入口静态闭包内的全部模块（第三方 / 应用各一个 chunk）。
           *    闭包对 import 封闭——闭包内模块的依赖必然也在闭包内，因此不会与任何其它 chunk 成环；
           *    也不按「哪些页面用到」再拆：这些模块在任何页面运行前都已加载，拆出来只会制造请求。
           * ② 壳层：非关键路径的 Semi 全部落在 `vendor-semi` 一个 chunk（Semi 内部 button↔iconButton、
           *    form↔各控件 等强连通分量全部留在 chunk 内；Semi 只被外部单向引用，不会形成跨 chunk 环）；
           *    被 ≥10 个页面共享的第三方 / 应用纯逻辑模块各合成一个 `vendor-common` / `app-shared`，登录后一次加载长期缓存。
           * ③ 页面层：重型库各自独立；其余第三方按「消费页面集合」精确分组（entriesAware，不做侧向合并）。
           *
           * 不要做的事（均已实测翻车，见 docs/frontend/bundle-performance.md）：
           * - `entriesAwareMergeThreshold` / `minSize` 回落：把消费方不同的子组合并，会把邻组的静态依赖
           *   （图表 / 编辑器）一并拖进消费方，登录页因此多出 3MB；
           * - `strictExecutionOrder: true`：模块包装器给 chunk 图加边，关键路径层会因一个 init 包装器
           *   引用整个公共层；
           * - 把 Semi 按组件拆散或与其 foundation 分开：跨 chunk 环 → TDZ（"reading 'PREFIX'"）白屏，构建仍 exit 0；
           * - 把 prismjs 与 Semi codeHighlight 分开：语言组件依赖 core 先设置全局 Prism，跨 chunk 后顺序丢失。
           * 任何分包改动都必须通过 `pnpm run check:bundle`（预算）与 `pnpm run smoke`（真实浏览器启动）。
           */
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                // Vite 运行时 helper（preload polyfill 等虚拟模块）独立成组且优先级最高：
                // 它被所有含动态 import 的 chunk 依赖，落入任何 vendor 包都会让入口被迫预载该包
                name: 'vite-runtime',
                test: (id: string) =>
                  id.includes('vite/preload-helper') ||
                  id.includes('vite/modulepreload-polyfill') ||
                  id.includes('vite/dynamic-import-helper') ||
                  id.includes('commonjsHelpers') ||
                  (entry === 'approval' && id.includes('vite-browser-external')),
                priority: 40,
              },
              // react 运行时（含 jsx-runtime）独立成组：全应用共享，绝不允许被合并进任何业务 / vendor 大包
              { name: 'vendor-react-core', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 30 },
              ...HEAVY_LIBRARIES.map(([name, test]) => ({ name: `vendor-${name}`, test, priority: 20 })),
              { name: 'initial-vendor', tags: ['$initial'], test: /node_modules/, priority: 16 },
              { name: 'initial-app', tags: ['$initial'], test: APP_SOURCE, priority: 16 },
              ...(entry === 'main'
                ? [
                    {
                      // 工作流监控的运维类 Tab（引擎诊断/作业账本/补偿工单）合并为单个懒加载块，控制分包数量。
                      name: 'workflow-monitor-secondary',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]workflow[\\/]monitor[\\/](?:WorkflowEngineDiagnosticsView|WorkflowJobsView|WorkflowCompensationsView)\.tsx$/,
                      priority: 13,
                    },
                    {
                      // 分析契约只被分析路由消费：独立成按需块，避免被 shared-common 吸入 AdminLayout 首屏。
                      name: 'analytics-contracts',
                      test: /[\\/]packages[\\/]shared[\\/]src[\\/]analytics[\\/]/,
                      priority: 13,
                    },
                    {
                      // 行为分析外壳与共享上下文/格式工具独立成块，路由首屏只加载它，不拖入其它子页面。
                      name: 'analytics-shell',
                      test: /(?:[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?:AnalyticsPage\.tsx|BehaviorScopeBar\.tsx|behavior-(?:days|scope)-context\.tsx|analytics-(?:format|shared|saved-reports|tag-colors)\.tsx?|AnalyticsComparison\.tsx)|[\\/]packages[\\/]web[\\/]src[\\/]hooks[\\/]queries[\\/]analytics\.ts)$/,
                      priority: 13,
                    },
                    {
                      // 默认概览 Tab 独立成块，首屏只加载概览；其余 Tab 按使用频次分 3 个懒加载组，控制分包总数。
                      name: 'analytics-tabs-overview',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/]AnalyticsOverviewTab\.tsx$/,
                      priority: 13,
                    },
                    {
                      name: 'analytics-tabs-core',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?:AnalyticsRealtimeTab|AnalyticsPerfTab|AnalyticsMetricTab)\.tsx$/,
                      priority: 13,
                    },
                    {
                      name: 'analytics-tabs-explore',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?:AnalyticsEventQueryTab|AnalyticsExperimentsTab|AnalyticsFunnelTab|AnalyticsAcquisitionTab)\.tsx$/,
                      priority: 13,
                    },
                    {
                      name: 'analytics-tabs-content',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?:AnalyticsDwellTab|AnalyticsFeatureTab|AnalyticsSessionsTab|AnalyticsHeatmapTab)\.tsx$/,
                      priority: 13,
                    },
                    {
                      name: 'analytics-tabs-users',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?:AnalyticsRetentionTab|AnalyticsPathTab|AnalyticsUsersTab)\.tsx$/,
                      priority: 13,
                    },
                    {
                      // 数据管理/错误监控/回放等非行为 Tab 子页合并为路由级共享块，保持旧分块数量而不进入行为路由首屏。
                      name: 'analytics-pages',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/]pages[\\/]analytics[\\/](?!(?:AnalyticsPage\.tsx|BehaviorScopeBar\.tsx|behavior-(?:days|scope)-context\.tsx|analytics-(?:format|shared|saved-reports|tag-colors)\.tsx?|AnalyticsComparison\.tsx|Analytics(?:Overview|Realtime|Perf|Metric|EventQuery|Experiments|Funnel|Acquisition|Dwell|Feature|Sessions|Heatmap|Retention|Path|Users)Tab\.tsx)$)/,
                      priority: 13,
                    },
                    {
                      // Orders, events and the demo use the same deferred payment contracts and query definitions.
                      name: 'payment-data',
                      test: /[\\/]packages[\\/](?:web[\\/]src[\\/]hooks[\\/]queries[\\/]payment-[^\\/]+\.ts$|shared[\\/]src[\\/]payment[\\/]contracts[\\/])/,
                      priority: 13,
                    },
                    {
                      // Merge the small tab helpers into one request on the AdminLayout critical path.
                      name: 'workspace-tabs',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/](?:utils[\\/]tab-list\.ts|layouts[\\/]admin[\\/]useSideTabsTransition\.ts)$/,
                      priority: 13,
                    },
                  ]
                : []),
              // Semi 中带重型依赖、且核心组件从不反向引用的部分单独成 chunk：markdownRender / chat（MDX + acorn +
              // micromark ≈ 650KB）、codeHighlight（连同其唯一消费的 prismjs：core 必须先于语言组件求值，二者不可分离）、
              // jsonViewer。它们只单向依赖核心，不会形成跨 chunk 环。
              // cropper 被 upload 引用、image 被多处引用，必须留在核心。
              {
                name: 'vendor-semi-markdown',
                test: /node_modules[\\/](?:@douyinfe[\\/](?:semi-ui|semi-foundation)[\\/]lib[\\/]es[\\/](?:aiChatDialogue|aiChatInput|chat|markdownRender|codeHighlight|jsonViewer)|prismjs)[\\/]/,
                priority: 15,
              },
              // 媒体播放器与 markdown 族分开：文件预览只用播放器，不应连带 MDX 解析器
              {
                name: 'vendor-semi-media',
                test: /node_modules[\\/]@douyinfe[\\/](?:semi-ui|semi-foundation)[\\/]lib[\\/]es[\\/](?:lottie|videoPlayer|audioPlayer)[\\/]/,
                priority: 15,
              },
              // 表单家族单独成 chunk（≈700KB / 190KB gz）：Semi Form 的 BaseForm 静态引入全部字段控件，加上只经 Form 使用的
              // 重控件 Cascader / TreeSelect / Upload(+Cropper) / TagInput / AutoComplete / Transfer。核心对它们仅有的反向依赖是
              // input/inputGroup → form/label（因此 form/label 与 semi-foundation 的 form/* 留在核心）与 image/previewFooter → slider
              // （因此 Slider 留在核心），其余全部单向依赖核心、不会成环。DatePicker / TimePicker / InputNumber / Rating / PinCode
              // 被壳层（search-filters、FeedbackWidget）或登录页直接使用，留在核心。登录页不用 Form（见 App.tsx），
              // 这一族因此只在打开带表单的页面时加载。
              {
                name: 'vendor-semi-form',
                test: /node_modules[\\/]@douyinfe[\\/](?:semi-ui[\\/]lib[\\/]es[\\/](?:form[\\/](?!label\.js)|(?:cascader|treeSelect|upload|cropper|tagInput|autoComplete|transfer)[\\/])|semi-foundation[\\/]lib[\\/]es[\\/](?:cascader|treeSelect|upload|cropper|tagInput|autoComplete|transfer)[\\/])/,
                priority: 15,
              },
              {
                name: 'vendor-semi',
                test: /node_modules[\\/]@douyinfe[\\/](?:semi-ui|semi-foundation|semi-icons|semi-animation)[\\/]/,
                priority: 14,
              },
              // 小入口的延迟图标共用一个包，避免单个图标产生独立请求。
              ...(entry === 'approval' || entry === 'member'
                ? [{ name: `vendor-${entry}-icons`, test: /node_modules[\\/]lucide-react[\\/]/, priority: 13 }]
                : []),
              // Query observers share one deferred framework boundary in the small approval app.
              // Modules already needed by its entry remain in the higher-priority initial groups.
              ...(entry === 'approval'
                ? [
                    {
                      name: 'vendor-approval-query',
                      test: /node_modules[\\/]@tanstack[\\/](?:react-query|query-core)[\\/]/,
                      priority: 13,
                    },
                  ]
                : []),
              // Debounce/throttle hooks share one framework, rather than a tiny chunk per consuming page.
              ...(entry === 'approval'
                ? [
                    {
                      name: 'vendor-approval-pacer',
                      test: /node_modules[\\/]@tanstack[\\/](?:react-pacer|pacer)[\\/]/,
                      priority: 13,
                    },
                  ]
                : []),
              // The preview panel no longer imports libarchive `?url` assets
              // (worker/wasm ship pristine under public/vendor/libarchive),
              // so only the panel module itself needs to stay out of the shared chunks.
              ...(entry === 'approval'
                ? [
                    {
                      name: 'approval-file-preview',
                      test: (id: string) =>
                        id.includes('virtual:file-viewer-renderers') ||
                        /[\\/]components[\\/]FileViewerPreviewPanel\.tsx$/.test(id),
                      priority: 13,
                    },
                  ]
                : []),
              // Reused approval display/search helpers are small and use the same existing UI foundation.
              // Keep them together instead of emitting a separate request for every sub-kilobyte helper.
              // DateTimeText 不在此组：它必须落入 app-shared 才能与 table-columns 断开跨 chunk 环。
              ...(entry === 'approval'
                ? [
                    {
                      name: 'approval-ui',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/](?:components[\\/](?:UserAvatar|PageLoading|workflow[\\/]WorkflowPriorityTag)\.tsx$|hooks[\\/]usePinyinReady\.ts$)/,
                      priority: 12,
                    },
                    {
                      name: 'approval-list-state',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/](?:hooks[\\/]use(?:ListSearch|ListUrl|Pagination|FilterQuery|ReplaceRouterSearch)\.ts$|lib[\\/](?:list-(?:url-state|filter-memory)\.ts|list-page-state\.tsx|entity-relation-navigation\.ts)$|lib[\\/]page-route-context\.tsx$)/,
                      priority: 12,
                    },
                  ]
                : []),
              ...(entry === 'member'
                ? [
                    {
                      name: 'member-account',
                      test: /[\\/]packages[\\/]web[\\/]src[\\/](?:member[\\/](?:hooks[\\/]queries\.ts|components[\\/](?:FieldRow|MemberPage)\.tsx)|components[\\/]ListPagination\.tsx)$/,
                      priority: 12,
                    },
                  ]
                : []),
              // Reference metadata and validation are shared by triggers and contracts, independently of UI.
              // 这些模块被延迟加载的关联契约在模块顶层直接读取（`z.enum(ENTITY_TIMELINE_EVENT_TYPES)` 等），
              // 因此必须与 entity-discovery 同层或更早，绝不能落回会反向 import entity-discovery 的共享包：
              // 那样会形成跨 chunk 环，契约在实体化时读到 undefined，入口直接抛“Cannot convert undefined or null to object”。
              {
                name: 'entity-primitives',
                test: (id: string) =>
                  /[\\/]packages[\\/]shared[\\/]src[\\/](?:core[\\/](?:entity-ref|timeline)\.ts$|platform[\\/](?:entity-catalog|entity-registry|entity-detail-routes|entity-timeline-events|entity-watches|manual-relations)\.ts$)/.test(
                    id,
                  ) ||
                  (entry === 'approval' &&
                    /[\\/]packages[\\/]web[\\/]src[\\/](?:utils[\\/](?:date|avatar-color)\.ts$|components[\\/]signature[\\/]SignatureClientContext\.tsx$)/.test(
                      id,
                    )),
                priority: 12,
              },
              // Only the deferred runtime belongs here. Never force trigger components or shared reference
              // primitives into its chunk: static consumers would then eagerly load the entire relation UI.
              {
                name: 'entity-discovery',
                test: /[\\/]packages[\\/](?:web[\\/]src[\\/](?:components[\\/](?:entity-relations[\\/](?!EntityRelationButton\.tsx$|entity-navigation\.ts$)|MenuCommandPalette\.tsx$)|hooks[\\/]queries[\\/](?:entity-relations|entity-timeline|entity-watches|global-search)\.ts$|utils[\\/](?:entity-relations|global-search)\.ts$)|shared[\\/]src[\\/]platform[\\/]contracts[\\/](?:entity-relations|entity-timeline|entity-watches|global-search)\.ts$)/,
                priority: 12,
              },
              { name: 'vendor-common', test: /node_modules/, priority: 10, minShareCount: 10 },
              { name: 'shared-common', test: /[\\/]packages[\\/]shared[\\/]src[\\/]/, priority: 8, minShareCount: 10 },
              { name: 'app-shared', test: APP_SHARED_LOGIC, priority: 8, minShareCount: 10 },
              // 小于 768B 的 entriesAware 子组（主要是按页面组合拆出的 lucide 图标/辅助模块）合并到最近邻子组，减少请求数；体积预算仍由 check:bundle 守护。
              {
                name: 'vendor',
                test: /node_modules/,
                priority: 5,
                entriesAware: true,
                entriesAwareMergeThreshold: 768,
              },
            ],
          },
        },
      },
    },
    optimizeDeps: {
      // decimal.js 是 CJS 包（经 @univerjs 公式引擎等间接引入），Vite 在 HMR 热更新时
      // 有时无法保证其初始化顺序，导致 "not a constructor" 报错。强制预构建后，
      // 模块始终以 ESM 形式完整初始化，消除该竞态问题。
      include: ['decimal.js'],
    },
    server: {
      port,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          ws: true,
        },
        // CMS 前台预览（/__cms/{siteCode}/...）由后端 SSR 渲染，需转发到 server
        '/__cms': {
          target: apiTarget,
          changeOrigin: true,
        },
        // 浏览器 OTLP/HTTP：/otel/v1/{traces,metrics,logs} → Collector /v1/{traces,metrics,logs}
        '/otel': {
          target: otelTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/otel/, ''),
        },
      },
    },
  };
});
