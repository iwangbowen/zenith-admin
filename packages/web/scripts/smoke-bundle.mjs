#!/usr/bin/env node
/**
 * 构建产物启动冒烟（TDZ 白屏护栏）：用真实浏览器打开 dist 三入口，拦截全部 /api/** 返回
 * 结构合法的空夹具（{code,message,data}），断言：
 *   1. 无 TDZ 类错误（ReferenceError / Cannot access before initialization / reading 'PREFIX'）；
 *   2. 对应根节点有可见子节点（白屏即失败）。
 * 其余业务错误（夹具数据不完整导致的渲染异常）只告警不失败——本冒烟只守「构建成功 ≠ 能启动」这一类回归。
 *
 *   node scripts/smoke-bundle.mjs [--dist <path>] [--entry index.html]
 * 前置：dist 已构建；浏览器依赖 playwright 的 chromium（首次运行需 pnpm exec playwright install chromium）。
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(opt('--dist', join(webRoot, 'dist')));
const onlyEntry = opt('--entry', '');
const publicSettings = {
  auth: { captchaEnabled: false, captchaComplexity: 'medium', allowRegistration: false, forgotPasswordEnabled: false },
  identitySecurity: {
    password: {
      minLength: 6,
      requireUppercase: false,
      requireSpecialChar: false,
      expiryEnabled: false,
      expiryDays: 90,
    },
  },
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** 把 URL path 解析到 dist 内：拒绝路径穿越 / 空字节，命中返回绝对路径，越界返回 null。 */
function resolveWithinDist(rawPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const candidate = resolve(dist, decoded.replace(/^[/\\]+/, ''));
  if (candidate !== dist && !candidate.startsWith(dist + sep)) return null;
  return candidate;
}

function startServer() {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let pathname = url.pathname;
      if (pathname === '/') pathname = '/index.html';
      let file = resolveWithinDist(pathname);
      if (file && (!existsSync(file) || !statSync(file).isFile())) file = null;
      if (!file) {
        // 静态资源缺失必须 404：回退 HTML 会伪装成 200 并掩盖真实的分包加载失败
        if (extname(pathname)) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end('Not Found');
          return;
        }
        // SPA 回退：三入口按路径归属，未命中静态文件回落到对应 HTML
        const html = pathname.startsWith('/member')
          ? 'member.html'
          : pathname.startsWith('/approval')
            ? 'approval.html'
            : 'index.html';
        file = join(dist, html);
      }
      try {
        const type = MIME[extname(file)] ?? 'application/octet-stream';
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
        res.end(readFileSync(file));
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Not Found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolveServer({ server, port: server.address().port }));
  });
}

/** 按 URL 形状拼空夹具：列表类返回 []、分页返回分页信封、其余返回 {} */
function fixtureFor(url) {
  if (new URL(url).pathname.endsWith('/api/settings/public'))
    return { code: 0, message: 'success', data: publicSettings };
  const data = /\/list|\/all\b|menus|options|tree|children/.test(url)
    ? []
    : /page|records|rows|items/.test(url)
      ? { list: [], total: 0, page: 1, pageSize: 10 }
      : {};
  return { code: 0, message: 'success', data };
}

const TDZ_RE = /ReferenceError|Cannot access before initialization|reading '(PREFIX|_chunk|__vite)|is not defined/i;

async function main() {
  const { chromium } = await import('playwright');
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const manifest = JSON.parse(readFileSync(join(webRoot, 'entries.json'), 'utf8')).entries;
  const failures = [];
  const browser = await chromium.launch({ channel: opt('--channel', undefined) });
  try {
    for (const [name, meta] of Object.entries(manifest)) {
      if (onlyEntry && meta.input !== onlyEntry) continue;
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(String(err?.stack ?? err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      await page.route('**/api/**', (route) => {
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(fixtureFor(route.request().url())),
        });
      });
      const htmlPath = meta.input === 'index.html' ? '/' : `/${meta.input}`;
      await page.goto(`${base}${htmlPath}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(2500);
      const childCount = await page.evaluate(
        () => document.querySelector('#root, #member-root, #approval-root')?.childElementCount ?? 0,
      );
      const tdz = errors.filter((e) => TDZ_RE.test(e));
      if (childCount === 0) failures.push(`${name}(${meta.input}) 根节点无子元素（疑似白屏）`);
      if (tdz.length) failures.push(`${name}(${meta.input}) 检出 TDZ 类错误：${tdz[0].split('\n')[0]}`);
      const other = errors.filter((e) => !TDZ_RE.test(e));
      if (other.length) console.warn(`[smoke] ${name} 其他控制台错误（不阻断）：${other[0]?.split('\n')[0]}`);
      console.log(`[smoke] ${name}(${meta.input}) 根子节点=${childCount} TDZ错误=${tdz.length}`);
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) {
    console.error('\n✖ Smoke 失败：\n' + failures.map((f) => `  - ${f}`).join('\n'));
    process.exit(1);
  }
  console.log('✔ Smoke 通过（三入口均可启动且无 TDZ 错误）');
}

main().catch((err) => {
  console.error('Smoke 执行异常：', err);
  process.exit(2);
});
