// 开发启动脚本：
//   migrate → seed → esbuild 增量打包 → node 启动并监听源码变化。
//
// 开发态不再由 tsx 逐文件转译模块图：esbuild 将 server + @zenith/shared 打成少量 ESM chunk，
// 动态 import 按需拆 chunk，node_modules 保持 external。重建后先停止旧进程再启动新构建目录。
//
// Windows 下 node-pty 与 Node Inspector 附加存在已知死锁（microsoft/node-pty#640）：
// `pnpm run dev` 是运行模式，不附加调试器；需要调试后端时使用 VS Code 的 "Debug: Server"
// 启动配置（ws-terminal 会检测 inspector 并禁用 Web 终端）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, promises as fs, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { context as esbuildContext } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_ROOT = path.join(ROOT, '.dev');
const WATCHED_ROOTS = [
  path.join(ROOT, 'src'),
  path.resolve(ROOT, '../shared/src'),
  path.resolve(ROOT, '../analytics-sdk/src'),
];
const SPLIT = process.argv.includes('--split');
const serverRequire = createRequire(path.join(ROOT, 'package.json'));
// Node ESM（.dev/build-N 下的运行文件）不会读取 NODE_PATH，只沿祖先 node_modules 解析；
// 因此不能用 createRequire 的 NODE_PATH 结果判断“可外置”，否则 pnpm 提升包会在运行时找不到。
const runtimeNodeModules = [
  path.join(ROOT, 'node_modules'),
  path.resolve(ROOT, '../node_modules'),
  path.resolve(ROOT, '../../node_modules'),
];
const canResolveFromServer = (specifier) => {
  try {
    serverRequire.resolve(specifier);
  } catch {
    return false;
  }
  const parts = specifier.split('/');
  const packageName = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return runtimeNodeModules.some((dir) => existsSync(path.join(dir, packageName)));
};

const env = { ...process.env };
env.NODE_ENV ??= 'development';
if (process.platform === 'win32') {
  delete env.NODE_OPTIONS;
  delete env.VSCODE_INSPECTOR_OPTIONS;
}

/** 顺序执行初始化脚本，失败即退出。 */
function runSync(command) {
  const result = spawnSync(command, { cwd: ROOT, stdio: 'inherit', env, shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// 1) 数据库迁移  2) 种子数据（源码指纹未变化时跳过完整 seed）
runSync('tsx src/db/migrate.ts');
runSync('node scripts/seed-state.mjs ensure');

// 3) 清理上次构建目录并启动 esbuild watch + 子进程
rmSync(DEV_ROOT, { recursive: true, force: true });

let buildSeq = 0;
let currentOutDir = '';
let currentDir = '';
const children = new Set();
let exiting = false;
let restarting = false;

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopChildren() {
  const running = [...children];
  children.clear();
  await Promise.all(
    running.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
      await Promise.race([exited, pause(4_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 忽略 */
        }
        await Promise.race([exited, pause(1_000)]);
      }
    }),
  );
}

function resolveRoles() {
  if (SPLIT)
    return [
      ['api', 'api'],
      ['worker', 'worker'],
    ];
  return [['server', env.ZENITH_ROLES ?? 'all']];
}

async function startChildren(outDir) {
  for (const [label, roles] of resolveRoles()) {
    const child = spawn(process.execPath, ['--enable-source-maps', path.join(outDir, 'index.js')], {
      cwd: ROOT,
      env: { ...env, ZENITH_ROLES: roles },
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', (err) => console.error(`[dev] ${label} 进程启动失败:`, err));
    child.on('exit', (code, signal) => {
      children.delete(child);
      if (exiting || restarting) return;
      if (code !== 0 && signal === null)
        console.error(`[dev] ${label} 进程退出（code=${code ?? 0}），等待文件变化后重启`);
    });
    children.add(child);
  }
}

async function activateBuild(newDir) {
  const previousDir = currentDir;
  await stopChildren();
  currentDir = newDir;
  await startChildren(newDir);
  if (previousDir && previousDir !== newDir) {
    void fs.rm(previousDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

let firstResolve;
const firstBuild = new Promise((resolve) => {
  firstResolve = resolve;
});
let firstSettled = false;
function settleFirst(ok) {
  if (firstSettled) return;
  firstSettled = true;
  firstResolve(ok);
}

const normalizePath = (filename) => filename.replaceAll('\\', '/');
const localRoots = WATCHED_ROOTS.map(normalizePath);
const isLocalSource = (filename) => {
  const normalized = normalizePath(filename);
  return localRoots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
};

const loaderFor = (filename) => {
  if (filename.endsWith('.tsx')) return 'tsx';
  if (filename.endsWith('.ts') || filename.endsWith('.mts') || filename.endsWith('.cts')) return 'ts';
  if (filename.endsWith('.jsx')) return 'jsx';
  return 'js';
};

const devBundlePlugin = {
  name: 'zenith-dev-source-urls',
  setup(build) {
    // 第三方依赖保持 external；工作区包（@zenith/shared）参与打包
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point') return null;
      const p = args.path;
      if (!p || p.startsWith('.') || p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(p)) return null;
      if (p.startsWith('node:') || p.startsWith('data:') || p.startsWith('file:') || p.startsWith('bun:')) return null;
      if (p === '@zenith/shared' || p.startsWith('@zenith/shared/')) return null;
      if (p === '@zenith/analytics-sdk' || p.startsWith('@zenith/analytics-sdk/')) return null;
      // 工作区源码会打进 .dev 输出：其依赖若不在 server 可见的 node_modules（pnpm 严格布局不会提升），
      // 交由 esbuild 从来源包解析并打包，避免运行时在 .dev/build-N/chunks 下找不到包。
      if (isLocalSource(args.importer) && !canResolveFromServer(p)) return null;
      return { path: p, external: true };
    });

    // 保留源码位置的 import.meta.url：createRequire / 主题 CSS / 字体 / 渲染指纹等相对路径与源码直跑一致。
    // openapi-warmup 例外：其 worker URL 必须指向本次构建目录下的预打包 worker。
    build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
      const filename = args.path;
      if (!isLocalSource(filename)) return null;
      const source = await fs.readFile(filename, 'utf8');
      if (!source.includes('import.meta.url')) return { contents: source, loader: loaderFor(filename) };
      const targetUrl = filename.endsWith(`${path.sep}bootstrap${path.sep}openapi-warmup.ts`)
        ? pathToFileURL(path.join(currentOutDir, 'index.js')).href
        : pathToFileURL(filename).href;
      const contents = source.replaceAll('import.meta.url', JSON.stringify(targetUrl));
      return { contents, loader: loaderFor(filename) };
    });

    build.onStart(() => {
      buildSeq += 1;
      currentOutDir = path.join(DEV_ROOT, `build-${buildSeq}`);
    });

    build.onEnd(async (result) => {
      if (result.errors.length > 0) {
        for (const error of result.errors) {
          const loc = error.location
            ? `${path.relative(ROOT, error.location.file)}:${error.location.line}:${error.location.column} `
            : '';
          console.error(`[dev] bundle error: ${loc}${error.text}`);
        }
        settleFirst(false);
        return;
      }
      const outDir = currentOutDir;
      try {
        await fs.mkdir(outDir, { recursive: true });
        for (const file of result.outputFiles ?? []) {
          const rel = path.relative(DEV_ROOT, file.path);
          const target = path.join(outDir, rel);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, file.contents);
        }
        if (!existsSync(path.join(outDir, 'index.js'))) throw new Error('bundle 产物缺少 index.js');
        await activateBuild(outDir);
        settleFirst(true);
      } catch (err) {
        console.error('[dev] 构建产物写入或重启失败:', err);
        settleFirst(false);
      }
    });
  },
};

const ctx = await esbuildContext({
  absWorkingDir: ROOT,
  entryPoints: {
    index: 'src/index.ts',
    'openapi-warmup-worker': 'src/bootstrap/openapi-warmup-worker.ts',
  },
  outdir: DEV_ROOT,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  jsx: 'automatic',
  jsxImportSource: 'react',
  sourcemap: true,
  sourcesContent: true,
  write: false,
  entryNames: '[name]',
  chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'assets/[name]-[hash]',
  logLevel: 'silent',
  plugins: [devBundlePlugin],
});

await ctx.watch();
const firstOk = await firstBuild;
if (!firstOk) console.error('[dev] 初始构建失败，继续监听源码变化');

async function shutdown() {
  if (exiting) return;
  exiting = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* 已退出 */
    }
  }
  try {
    await ctx.dispose();
  } catch {
    /* 忽略 */
  }
  await stopChildren();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void shutdown();
  });
}
