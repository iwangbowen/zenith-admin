#!/usr/bin/env node
/**
 * Chunk 环检测（TDZ 白屏护栏）：沿入口静态闭包构建 chunk 图并求强连通分量（SCC），
 * 任一 SCC 大小 > 1 视为跨 chunk 环并失败（环是 TDZ 的必要条件，smoke 负责充分检测）。
 *
 * 口径：index.html 闭包 = 入口脚本 + AdminLayout + Dashboard 静态闭包；member/approval 用各自入口闭包。
 * 只查闭包内子图——懒加载页面 chunk 之间的引用不构成首屏求值顺序问题，避免误报。
 *
 *   node scripts/check-chunk-cycles.mjs [--dist ../dist]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(opt('--dist', join(webRoot, 'dist')));
if (!existsSync(dist)) {
  console.error(`未找到构建产物：${dist}（先执行 pnpm run build）`);
  process.exit(2);
}
await init();

// 与 bundle-analyze.mjs 相同的 chunk 载入口径（assetsDir/文件名 为键、静态边同目录解析）
const chunks = new Map();
const assetDirs = readdirSync(dist, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^assets/.test(d.name))
  .map((d) => d.name);
for (const assetsDir of assetDirs) {
  for (const file of readdirSync(join(dist, assetsDir)).filter((f) => f.endsWith('.js'))) {
    const code = readFileSync(join(dist, assetsDir, file), 'utf8');
    const [imports] = parse(code, file);
    const st = new Set();
    for (const imp of imports) {
      if (!imp.specifier || !imp.specifier.endsWith('.js') || imp.glob || imp.type === 'dynamic') continue;
      st.add(`${assetsDir}/${basename(imp.specifier)}`);
    }
    chunks.set(`${assetsDir}/${file}`, { static: st, assetsDir, file });
  }
}

function closure(roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const n = stack.pop();
    if (seen.has(n) || !chunks.has(n)) continue;
    seen.add(n);
    for (const d of chunks.get(n).static) stack.push(d);
  }
  return seen;
}

function entryScripts(html) {
  const src = readFileSync(join(dist, html), 'utf8');
  return [...src.matchAll(/<script type="module"[^>]*src="([^"]+\.js)"/g)].map((m) =>
    m[1].split('/').slice(-2).join('/'),
  );
}

/** Tarjan SCC（迭代版，避免大图递归爆栈） */
function stronglyConnected(nodes, edgesOf) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const result = [];
  let counter = 0;
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, ci] = frame;
      if (ci === 0) {
        index.set(v, counter);
        low.set(v, counter);
        counter++;
        stack.push(v);
        onStack.add(v);
      }
      const succ = [...edgesOf(v)].filter((w) => nodes.has(w));
      if (ci < succ.length) {
        frame[1]++;
        const w = succ[ci];
        if (!index.has(w)) {
          work.push([w, 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w)));
        }
      } else {
        if (low.get(v) === index.get(v)) {
          const comp = [];
          let w;
          do {
            w = stack.pop();
            onStack.delete(w);
            comp.push(w);
          } while (w !== v);
          result.push(comp);
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
      }
    }
  }
  return result;
}

const entriesManifest = JSON.parse(readFileSync(join(webRoot, 'entries.json'), 'utf8')).entries;
const failures = [];
for (const [name, meta] of Object.entries(entriesManifest)) {
  const html = meta.input;
  if (!existsSync(join(dist, html))) continue;
  const roots = entryScripts(html);
  if (roots.length === 0) {
    failures.push(`${name}(${html}) 未解析到入口 module script（构建产物结构异常）`);
    continue;
  }
  const entryAssetsDir = chunks.get(roots[0])?.assetsDir;
  if (!entryAssetsDir) {
    failures.push(`${name}(${html}) 入口脚本未找到对应 chunk：${roots[0]}`);
    continue;
  }
  if (html === 'index.html') {
    for (const re of [/^AdminLayout-/, /^DashboardPage-/]) {
      for (const [key, c] of chunks) if (re.test(c.file) && c.assetsDir === entryAssetsDir) roots.push(key);
    }
  }
  const graph = closure(roots);
  const cycles = stronglyConnected(graph, (n) => chunks.get(n).static).filter((c) => c.length > 1);
  for (const cycle of cycles) {
    failures.push(
      `${name}(${html}) 检出跨 chunk 环（${cycle.length} 个 chunk，TDZ 风险）：${cycle.sort().join(' -> ')}`,
    );
  }
}

if (failures.length) {
  console.error('\n✖ Chunk 环检测失败：\n' + failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
console.log('✔ Chunk 环检测通过（关键闭包内无跨 chunk 环）');
