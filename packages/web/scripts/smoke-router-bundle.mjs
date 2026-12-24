#!/usr/bin/env node
/**
 * 可离线运行的构建产物三入口路由 smoke 矩阵（CI 友好，无需后端与真实账号）：
 * - 启动极小静态服务器托管 dist，并用 Playwright 拦截 `/api/**` 返回固定 fixture；
 * - 通过预置 localStorage token 模拟已登录会话，验证后台/审批受保护路由、typed search、
 *   动态页面与固定业务深链 beforeLoad 守卫，以及会员受保护回跳。
 *
 * 用法：node scripts/smoke-router-bundle.mjs [--dist packages/web/dist] [--channel chrome]
 * 前置：已执行构建（例如 `VITE_DEPLOYMENT_ID=smoke pnpm --filter @zenith/web run build`）。
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(opt('--dist', join(webRoot, 'dist')));
const channel = opt('--channel', process.env.SMOKE_CHANNEL);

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
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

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
let mySettings = {
  ...publicSettings,
  identitySecurity: {
    ...publicSettings.identitySecurity,
    impersonation: { enabled: false },
    session: { idleTimeoutMinutes: 120 },
  },
  ui: {
    watermark: { enabled: false, content: '', fontSize: 14, opacity: 15 },
    quickChatEnabled: false,
    feedbackEntryEnabled: false,
    preferencesEntryEnabled: true,
    preferences: {
      defaults: {
        multiSelectLayout: 'single-line',
        terminal: {},
        grayscale: false,
        colorBlind: false,
        reduceMotion: false,
      },
      allowUserOverride: {},
    },
  },
  files: { chunkThresholdMb: 16, chunkSizeMb: 4, uploadDuplicatePolicy: 'reject' },
};

const adminUser = {
  id: 1,
  username: 'admin',
  nickname: '管理员',
  email: 'admin@smoke.local',
  phone: null,
  avatar: null,
  status: 'active',
  tenantId: null,
  viewingTenantId: null,
  roles: [{ id: 1, code: 'super_admin', name: '超级管理员' }],
  permissions: [
    'workflow:instance:create',
    'workflow:task:list',
    'workflow:task:handle',
    'workflow:instance:list',
    'drive:admin:link:list',
    'payment:ledger:list',
  ],
  permissionBoundaryAt: null,
};

async function loadPreferencePolicy() {
  const distPath = resolve(webRoot, '../shared/dist/preferences/index.js');
  if (!existsSync(distPath)) return undefined;
  try {
    const module = await import(pathToFileURL(distPath).href);
    return module.defaultPreferencePolicy;
  } catch {
    return undefined;
  }
}
const menu = (id, parentId, title, name, path, component, type = 'menu', children) => ({
  id,
  parentId,
  title,
  name,
  path,
  component,
  icon: 'Folder',
  type,
  sort: id,
  status: 'enabled',
  visible: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...(children ? { children } : {}),
});
const menus = [
  menu(100, 0, '企业网盘', 'DriveRoot', null, null, 'directory', [
    menu(
      101,
      100,
      '合规治理',
      'DriveAdminGovernance',
      '/drive/admin/governance',
      'drive/admin/DriveAdminGovernancePage',
    ),
  ]),
  menu(200, 0, '工作流引擎', 'WorkflowRoot', null, null, 'directory', [
    menu(201, 200, '发起申请', 'WorkflowLaunchpad', '/workflow/launchpad', 'workflow/launchpad/WorkflowLaunchpadPage'),
  ]),
  menu(300, 0, '用户管理', 'Users', '/system/users', 'users/UsersPage'),
  menu(400, 0, '资金台账', 'PaymentLedger', '/payment/ledger', 'payment/PaymentLedgerPage'),
];
const menuPaths = ['/drive/admin/governance', '/workflow/launchpad', '/system/users', '/payment/ledger'];

function apiData(url) {
  const { pathname, searchParams } = new URL(url);
  if (pathname === '/api/users' || /^\/api\/payment\/journals(?:\/accounts)?$/.test(pathname)) {
    return {
      list: [],
      total: 150,
      page: Number(searchParams.get('page') || 1),
      pageSize: Number(searchParams.get('pageSize') || 10),
    };
  }
  if (pathname === '/api/auth/me') return adminUser;
  if (pathname === '/api/payment/channels/operation-lookup') return [];
  if (pathname === '/api/menus/user') return menus;
  if (pathname === '/api/menus/paths') return menuPaths;
  if (pathname === '/api/settings/public') return publicSettings;
  if (pathname === '/api/settings/me') return mySettings;
  if (pathname === '/api/auth/preferences') return { overrides: {} };
  if (
    pathname === '/api/auth/favorite-menus' ||
    pathname === '/api/chat/conversations' ||
    pathname === '/api/async-tasks/mine' ||
    pathname === '/api/announcements/published' ||
    pathname === '/api/workflows/definitions/published' ||
    pathname.startsWith('/api/dicts/') ||
    pathname.endsWith('/definitions')
  )
    return [];
  if (
    /\/instances\/(?:handled-mine|pending-mine|cc-mine|drafts\/mine)$/.test(pathname) ||
    pathname === '/api/workflows/instances'
  ) {
    return { list: [], total: 0, page: 1, pageSize: 10 };
  }
  if (/\/list|\/all\b|menus|options|tree|children|paths/.test(pathname)) return [];
  if (/page|records|rows|items/.test(pathname)) return { list: [], total: 0, page: 1, pageSize: 10 };
  return {};
}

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
      const pathname = url.pathname;
      let file = resolveWithinDist(pathname === '/' ? '/index.html' : pathname);
      if (file && (!existsSync(file) || !statSync(file).isFile())) file = null;
      if (!file) {
        if (extname(pathname)) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end('Not Found');
          return;
        }
        const html = pathname.startsWith('/member')
          ? 'member.html'
          : pathname.startsWith('/approval')
            ? 'approval.html'
            : 'index.html';
        file = join(dist, html);
      }
      try {
        res.writeHead(200, {
          'content-type': MIME[extname(file)] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        });
        res.end(readFileSync(file));
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolveServer({ server, port: server.address().port }));
  });
}

async function launchBrowser() {
  const candidates = channel ? [{ channel }] : [undefined, { channel: 'chrome' }, { channel: 'msedge' }];
  let lastError;
  for (const options of candidates) {
    try {
      return await chromium.launch(options);
    } catch (error) {
      lastError = error;
    }
  }
  console.error('无法启动浏览器，请先执行 pnpm exec playwright install chromium，或使用 --channel chrome/msedge');
  throw lastError;
}

async function attachApiMocks(page, overrides = {}) {
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    const data = new URL(url).pathname === '/api/auth/preferences' ? { overrides } : apiData(url);
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, message: 'success', data }),
    });
  });
}

async function seedAdminToken(page, loginUrl) {
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('zenith_token', 'smoke-access-token'));
}

const results = [];
let failed = 0;

async function check(name, run) {
  try {
    await run();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error });
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main() {
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error(
      `未找到构建产物：${dist}，请先构建 @zenith/web（例如设置 VITE_DEPLOYMENT_ID 后执行 pnpm --filter @zenith/web run build）`,
    );
  }
  const preferencePolicy = await loadPreferencePolicy();
  const policy = preferencePolicy ?? mySettings.ui.preferences;
  mySettings = {
    ...mySettings,
    ui: {
      ...mySettings.ui,
      preferences: {
        ...policy,
        defaults: { ...policy.defaults, enableTabs: true, keepTabs: true, tabsPosition: 'top', autoHideTabs: false },
      },
    },
  };
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();
  console.log(`构建产物路由 smoke 矩阵：${base}（dist: ${dist}）`);
  try {
    // 管理后台：预置 token，无后端与登录接口
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    const adminPageErrors = [];
    adminPage.on('pageerror', (error) => adminPageErrors.push(error.message));
    await attachApiMocks(adminPage, { syncListStateToUrl: true });
    await seedAdminToken(adminPage, `${base}/login`);

    await check('admin(bundle): 受保护路由加载后台壳层', async () => {
      await adminPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await adminPage.locator('.admin-header').waitFor({ timeout: 20_000 });
      await adminPage.getByText('企业网盘', { exact: true }).first().waitFor({ timeout: 20_000 });
    });

    await check('admin(bundle): 动态页面 typed search', async () => {
      await adminPage.goto(`${base}/drive/admin/governance?tab=logs`, { waitUntil: 'domcontentloaded' });
      await adminPage
        .locator('.admin-content')
        .getByRole('tab', { name: '外链访问日志', selected: true })
        .waitFor({ timeout: 20_000 });
    });

    await check('admin(bundle): 列表深链和后台标签恢复筛选、分页和排序', async () => {
      const params = new URLSearchParams({
        'list.filters': JSON.stringify({ keyword: 'smoke', status: 'enabled' }),
        'list.page': '3',
        'list.pageSize': '20',
        'list.sortBy': 'createdAt',
        'list.sortOrder': 'desc',
      });
      const request = adminPage.waitForRequest(
        (req) => {
          const url = new URL(req.url());
          return (
            url.pathname === '/api/users' &&
            url.searchParams.get('keyword') === 'smoke' &&
            url.searchParams.get('page') === '3' &&
            url.searchParams.get('pageSize') === '20' &&
            url.searchParams.get('sortBy') === 'createdAt'
          );
        },
        { timeout: 20_000 },
      );
      const owner = `${base}/system/users?${params}`;
      await Promise.all([request, adminPage.goto(owner)]);
      await adminPage.locator('input[placeholder="搜索用户名/昵称"]:visible').fill('changed');
      if (adminPage.url() !== owner) throw new Error('筛选草稿写入了地址栏');
      await adminPage.getByRole('button', { name: '查询', exact: true }).filter({ visible: true }).click();
      await adminPage.waitForURL((url) => {
        const submitted = JSON.parse(url.searchParams.get('list.filters') ?? '{}');
        return submitted.keyword === 'changed' && !url.searchParams.has('list.page');
      });
      await adminPage.goBack();
      await adminPage.waitForURL(owner);
      const adminTabs = adminPage.locator('.admin-tabs-bar .admin-tab-item');
      await adminTabs
        .first()
        .click({ timeout: 10_000 })
        .catch(async () => {
          const text = (await adminPage.locator('body').innerText()).slice(0, 280);
          throw new Error(`后台标签未显示：${text} ${adminPageErrors.join(' | ')}`);
        });
      await adminPage.waitForURL(`${base}/`);
      await adminTabs.filter({ hasText: '用户管理' }).click({ timeout: 10_000 });
      await adminPage.waitForURL(owner);
    });

    await check('admin(bundle): 同页资金列表独立恢复分页', async () => {
      const journalRequest = adminPage.waitForRequest((req) => {
        const url = new URL(req.url());
        return url.pathname === '/api/payment/journals' && url.searchParams.get('page') === '3';
      });
      await Promise.all([
        journalRequest,
        adminPage.goto(`${base}/payment/ledger?tab=journals&journals.page=3&accounts.page=2`),
      ]);
      const accountRequest = adminPage.waitForRequest((req) => {
        const url = new URL(req.url());
        return url.pathname === '/api/payment/journals/accounts' && url.searchParams.get('page') === '2';
      });
      await Promise.all([accountRequest, adminPage.getByRole('tab', { name: '账本账户' }).click()]);
      const params = new URL(adminPage.url()).searchParams;
      if (params.has('tab') || params.get('journals.page') !== '3' || params.get('accounts.page') !== '2') {
        throw new Error('切换页面内页签时改变了其他列表的页码');
      }
    });

    await check('admin(bundle): 固定业务深链 beforeLoad 守卫按菜单/权限放行', async () => {
      await adminPage.goto(`${base}/workflow/launch/1`, { waitUntil: 'domcontentloaded' });
      await adminPage.locator('.admin-header').waitFor({ timeout: 20_000 });
      await adminPage
        .locator('.admin-content')
        .getByText('流程定义不存在或未发布', { exact: true })
        .waitFor({ timeout: 20_000 });
    });

    await adminContext.close();

    await check('admin(bundle): 默认只应用列表链接参数并清理地址栏', async () => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await attachApiMocks(page);
        await seedAdminToken(page, `${base}/login`);
        const search = new URLSearchParams({
          'list.filters': JSON.stringify({ keyword: 'shared' }),
          'list.page': '3',
          'list.pageSize': '20',
          'filter.page': 'other',
          source: 'smoke',
        });
        const usersRequest = (keyword, pageNumber) =>
          page.waitForRequest((req) => {
            const { pathname, searchParams } = new URL(req.url());
            return (
              pathname === '/api/users' &&
              searchParams.get('keyword') === keyword &&
              searchParams.get('page') === pageNumber &&
              searchParams.get('pageSize') === '20'
            );
          });
        await Promise.all([usersRequest('shared', '3'), page.goto(`${base}/system/users?${search}#results`)]);
        const clean = `${base}/system/users?filter.page=other&source=smoke#results`;
        await page.waitForURL(clean);
        await page.locator('input[placeholder="搜索用户名/昵称"]:visible').fill('local');
        await Promise.all([
          usersRequest('local', '1'),
          page.getByRole('button', { name: '查询', exact: true }).filter({ visible: true }).click(),
        ]);
        if (page.url() !== clean) throw new Error('关闭同步时，列表操作改变了地址栏');
      } finally {
        await context.close();
      }
    });

    // 会员前台：无 token
    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    await attachApiMocks(memberPage);

    await check('member(bundle): 公开首页渲染且未登录回跳保留 returnTo', async () => {
      await memberPage.goto(`${base}/member.html#/`, { waitUntil: 'domcontentloaded' });
      await memberPage.getByText('会员中心', { exact: true }).first().waitFor({ timeout: 20_000 });
      await memberPage.goto(`${base}/member.html#/profile`, { waitUntil: 'domcontentloaded' });
      await memberPage.waitForURL(/#\/login\?returnTo=%2Fprofile/, { timeout: 20_000 });
    });

    await memberContext.close();

    // 移动审批：未登录回跳 + 已登录查询恢复
    const approvalContext = await browser.newContext();
    const approvalPage = await approvalContext.newPage();
    await attachApiMocks(approvalPage);

    await check('approval(bundle): 未登录访问跳转登录页', async () => {
      await approvalPage.goto(`${base}/approval.html#/`, { waitUntil: 'domcontentloaded' });
      await approvalPage.waitForURL(/#\/login\?returnTo=%2F/, { timeout: 20_000 });
      await approvalPage.getByRole('heading', { name: '移动审批' }).waitFor();
    });
    await approvalContext.close();

    const approvalAuthContext = await browser.newContext();
    const approvalSeedPage = await approvalAuthContext.newPage();
    await attachApiMocks(approvalSeedPage);
    await seedAdminToken(approvalSeedPage, `${base}/approval.html#/login`);
    await approvalSeedPage.close();
    const approvalAuthPage = await approvalAuthContext.newPage();
    await attachApiMocks(approvalAuthPage);

    await check('approval(bundle): 已登录恢复 tab/keyword/priority 查询', async () => {
      const filters = JSON.stringify({ tab: 'handled', keyword: 'smoke', priority: 'high' });
      await approvalAuthPage.goto(`${base}/approval.html#/?${new URLSearchParams({ 'list.filters': filters })}`, {
        waitUntil: 'domcontentloaded',
      });
      await approvalAuthPage
        .getByText(/优先级：高/)
        .first()
        .waitFor({ timeout: 20_000 });
      const selected = await approvalAuthPage.locator('[role="tab"][aria-selected="true"]').allInnerTexts();
      if (!selected.some((text) => text.includes('已办'))) {
        const tabs = await approvalAuthPage.locator('[role="tab"]').evaluateAll((els) =>
          els.map((el) => ({
            text: el.textContent,
            selected: el.getAttribute('aria-selected'),
            disabled: el.hasAttribute('disabled'),
          })),
        );
        throw new Error(
          `未恢复已办页签：selected=${JSON.stringify(selected)} tabs=${JSON.stringify(tabs)} body=${(await approvalAuthPage.locator('body').innerText()).slice(0, 160)}`,
        );
      }
    });
    await approvalAuthContext.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`结果：${results.filter((item) => item.ok).length} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
