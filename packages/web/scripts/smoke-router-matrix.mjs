#!/usr/bin/env node
/**
 * 三入口路由 smoke 矩阵（需先启动本地 Web dev server，默认 http://localhost:5373）：
 * - 管理后台：未登录跳转 → admin 登录 → 动态页面 typed search → 固定业务深链守卫 → Devtools
 * - 会员前台：公开首页 → 受保护路由带 returnTo 跳登录 → Devtools
 * - 移动审批：未登录跳转 → 登录 → fresh tab 恢复 tab/keyword/priority 查询 → Devtools
 *
 * 用法：node scripts/smoke-router-matrix.mjs [--base-url http://localhost:5373]
 * 环境变量：SMOKE_BASE_URL / SMOKE_USERNAME / SMOKE_PASSWORD
 */
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const base = opt('--base-url', process.env.SMOKE_BASE_URL ?? 'http://localhost:5373').replace(/\/+$/, '');
const username = process.env.SMOKE_USERNAME ?? 'admin';
const password = process.env.SMOKE_PASSWORD ?? '123456';
// Vite can serve a cold lazy page through many individual module requests.
const adminDeepLinkTimeout = 120_000;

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

async function loginAdminForm(page) {
  await page.getByPlaceholder('请输入用户名/手机号').fill(username);
  await page.getByPlaceholder('请输入密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function loginApprovalForm(page) {
  await page.getByPlaceholder('用户名/手机号').fill(username);
  await page.getByPlaceholder('密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function launchBrowser() {
  const channel = opt('--channel', process.env.SMOKE_CHANNEL);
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

async function waitForAdminPage(page, locator) {
  const main = page.locator('.admin-content');
  const failure = main.getByRole('heading', { name: /^(没有访问权限|页面不存在|页面组件加载失败|流程加载失败)$/ });
  try {
    await locator.or(failure).first().waitFor({ timeout: adminDeepLinkTimeout });
    if (await failure.isVisible()) throw new Error(await failure.innerText());
  } catch (error) {
    const loading = await main
      .getByRole('status', { name: '页面加载中' })
      .first()
      .isVisible()
      .catch(() => null);
    throw new Error(`${error.message}\n当前路径：${new URL(page.url()).pathname}${loading ? '\n页面仍在加载' : ''}`);
  }
}

async function main() {
  const browser = await launchBrowser();
  console.log(`路由 smoke 矩阵：${base}`);
  try {
    // ─── 管理后台 ────────────────────────────────────────────────────────────
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    const adminErrors = [];
    adminPage.on('pageerror', (error) => adminErrors.push(String(error)));

    await check('admin: 未登录访问 / 跳转登录页', async () => {
      await adminPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await adminPage.waitForURL(/\/login\?redirect=%2F/, { timeout: 20_000 });
      await adminPage.getByPlaceholder('请输入用户名/手机号').waitFor();
    });

    await check('admin: 登录后进入后台首页', async () => {
      await loginAdminForm(adminPage);
      await adminPage.waitForURL(`${base}/`, { timeout: 20_000 });
      await adminPage.getByText('系统管理', { exact: true }).waitFor({ timeout: 20_000 });
    });

    await check('admin: 动态页面 typed search 恢复 tab', async () => {
      await adminPage.goto(`${base}/drive/admin/governance?tab=logs`, { waitUntil: 'domcontentloaded' });
      const logTab = adminPage.locator('.admin-content').getByRole('tab', { name: '外链访问日志', selected: true });
      await waitForAdminPage(adminPage, logTab);
    });

    await check('admin: 固定业务深链 beforeLoad 守卫放行', async () => {
      await adminPage.goto(`${base}/workflow/launch/1`, { waitUntil: 'domcontentloaded' });
      const main = adminPage.locator('.admin-content');
      await waitForAdminPage(
        adminPage,
        main.getByRole('heading', { name: /^发起：/ }).or(main.getByText('流程定义不存在或未发布', { exact: true })),
      );
      if (!(await adminPage.locator('.admin-header').isVisible())) {
        throw new Error('业务深链未渲染在后台壳层内');
      }
    });

    await check('admin: ?tanstack-devtools 注入 Devtools', async () => {
      await adminPage.goto(`${base}/?tanstack-devtools`, { waitUntil: 'domcontentloaded' });
      await adminPage.locator('.TanStackRouterDevtools').waitFor({ state: 'attached', timeout: 20_000 });
    });

    await adminContext.close();

    // ─── 会员前台 ────────────────────────────────────────────────────────────
    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();

    await check('member: 公开首页可访问', async () => {
      await memberPage.goto(`${base}/member.html#/`, { waitUntil: 'domcontentloaded' });
      await memberPage.getByText('会员中心', { exact: true }).first().waitFor({ timeout: 20_000 });
      await memberPage.getByRole('button', { name: '登录', exact: true }).waitFor();
    });

    await check('member: 受保护路由跳转登录并保留 returnTo', async () => {
      await memberPage.goto(`${base}/member.html#/profile`, { waitUntil: 'domcontentloaded' });
      await memberPage.waitForURL(/#\/login\?returnTo=%2Fprofile/, { timeout: 20_000 });
    });

    await check('member: ?tanstack-devtools 注入 Devtools', async () => {
      await memberPage.goto(`${base}/member.html?tanstack-devtools#/`, { waitUntil: 'domcontentloaded' });
      await memberPage.locator('.TanStackRouterDevtools').waitFor({ state: 'attached', timeout: 20_000 });
    });

    await memberContext.close();

    // ─── 移动审批 ────────────────────────────────────────────────────────────
    const approvalContext = await browser.newContext();
    const approvalPage = await approvalContext.newPage();

    await check('approval: 未登录访问跳转登录页', async () => {
      await approvalPage.goto(`${base}/approval.html#/`, { waitUntil: 'domcontentloaded' });
      await approvalPage.waitForURL(/#\/login\?returnTo=%2F/, { timeout: 20_000 });
      await approvalPage.getByRole('heading', { name: '移动审批' }).waitFor();
    });

    await check('approval: 登录后进入待办列表', async () => {
      await loginApprovalForm(approvalPage);
      await approvalPage.waitForURL((url) => url.hash === '#/', { timeout: 20_000 });
      await approvalPage.getByRole('tab', { name: '待办' }).waitFor({ timeout: 20_000 });
    });

    await check('approval: fresh tab 恢复 tab/keyword/priority 查询', async () => {
      const detailPage = await approvalContext.newPage();
      const filters = JSON.stringify({ tab: 'handled', keyword: 'smoke', priority: 'high' });
      await detailPage.goto(`${base}/approval.html#/?${new URLSearchParams({ 'list.filters': filters })}`, {
        waitUntil: 'domcontentloaded',
      });
      await detailPage
        .getByText(/优先级：高/)
        .first()
        .waitFor({ timeout: 20_000 });
      const selected = await detailPage.locator('[role="tab"][aria-selected="true"]').allInnerTexts();
      if (!selected.some((text) => text.includes('已办'))) {
        throw new Error(`未恢复已办页签：${selected.join(', ')}`);
      }
      const search = new URLSearchParams(new URL(detailPage.url()).hash.split('?')[1]);
      if (search.get('list.filters') !== filters) {
        throw new Error('审批列表筛选未保留');
      }
      await detailPage.close();
    });

    await check('approval: ?tanstack-devtools 注入 Devtools', async () => {
      await approvalPage.goto(`${base}/approval.html?tanstack-devtools#/login`, { waitUntil: 'domcontentloaded' });
      await approvalPage.locator('.TanStackRouterDevtools').waitFor({ state: 'attached', timeout: 20_000 });
    });

    await approvalContext.close();

    if (adminErrors.length > 0) {
      failed += 1;
      console.error(`  FAIL  admin: pageerror\n        ${adminErrors.join('\n')}`);
    }
  } finally {
    await browser.close();
  }
  console.log(`结果：${results.filter((item) => item.ok).length} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
