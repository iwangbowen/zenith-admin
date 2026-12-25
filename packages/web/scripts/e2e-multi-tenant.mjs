#!/usr/bin/env node
/**
 * 多租户真实 UI E2E：
 * - 平台超管登录、套餐 CRUD + 分配功能、租户创建（初始化管理员）+ 租户概览 + 删除；
 * - 平台超管租户视角切换与恢复；
 * - 租户管理员使用租户编码登录、平台专属页面被拒绝、系统角色不可被租户修改。
 *
 * 用法：
 *   pnpm --filter @zenith/web run e2e:multi-tenant
 * 环境变量：
 *   E2E_BASE_URL（默认 http://localhost:5373）
 *   E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD（默认 admin / 123456）
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const base = opt('--base-url', process.env.E2E_BASE_URL ?? 'http://localhost:5373').replace(/\/+$/, '');
const adminUsername = process.env.E2E_ADMIN_USERNAME ?? 'admin';
const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? '123456';
const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
const packageName = `E2E套餐_${suffix}`;
const tenantName = `E2E租户_${suffix}`;
const tenantCode = `e2e_${suffix}`;
const tenantAdminUsername = `e2e_admin_${suffix}`;
const tenantAdminPassword = 'Daily123456';
const PAGE_TIMEOUT = 120_000;

let browser;
let failed = 0;
const results = [];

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
    throw error;
  }
}

async function launchBrowser() {
  const channel = opt('--channel', process.env.E2E_CHANNEL);
  const candidates = channel ? [{ channel }] : [undefined, { channel: 'chrome' }, { channel: 'msedge' }];
  let lastError;
  for (const options of candidates) {
    try {
      return await chromium.launch(options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function trackErrors(page, bucket) {
  page.on('pageerror', (error) => {
    const text = String(error);
    // 租户视角切换会替换 token 并 reload，在途请求按设计以 AbortError 取消
    if (text.includes('AbortError: Session changed')) return;
    bucket.push(text);
  });
}

function trackSetCookie(page, bucket) {
  page.on('response', (response) => {
    const setCookie = response.headers()['set-cookie'];
    if (setCookie) bucket.push(`${response.status()} ${new URL(response.url()).pathname} -> ${setCookie}`);
  });
}

async function gotoAdmin(page, path) {
  await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.admin-content').waitFor({ timeout: PAGE_TIMEOUT });
}

async function loginAdmin(page, { tenantCode, username, password }) {
  await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
  if (tenantCode) await page.locator('#login-tenant-code').fill(tenantCode);
  await page.locator('#login-username').fill(username);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.locator('.admin-header').waitFor({ timeout: PAGE_TIMEOUT });
}

async function confirmModal(page) {
  const dialog = page.locator('.semi-modal-content').last();
  await dialog.waitFor({ timeout: 15_000 });
  const ok = dialog.getByRole('button', { name: /^(保存|确定|确认|删除)$/ }).last();
  await ok.click();
}

async function waitRow(page, text) {
  const row = page.locator('.semi-table-tbody tr').filter({ hasText: text }).first();
  await row.waitFor({ timeout: 30_000 });
  return row;
}

async function main() {
  browser = await launchBrowser();

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  adminPage.setDefaultTimeout(30_000);
  const adminErrors = [];
  const adminSetCookies = [];
  trackErrors(adminPage, adminErrors);
  trackSetCookie(adminPage, adminSetCookies);
  let packageCreated = false;
  let tenantCreated = false;

  try {
    await check('平台超管通过 UI 登录', async () => {
      await loginAdmin(adminPage, { username: adminUsername, password: adminPassword });
      await adminPage.getByText('系统管理', { exact: true }).first().waitFor({ timeout: 30_000 });
    });

    await check('套餐页面：创建套餐并分配功能', async () => {
      await gotoAdmin(adminPage, '/system/tenant-packages');
      await adminPage.getByRole('columnheader', { name: '套餐名称' }).waitFor({ timeout: 60_000 });
      await adminPage.getByRole('button', { name: '新增', exact: true }).click();
      const dialog = adminPage.locator('.semi-modal-content').last();
      await dialog.getByPlaceholder('请输入套餐名称').fill(packageName);
      await dialog.getByPlaceholder('留空表示不限制').fill('8');
      await dialog.getByPlaceholder('请输入备注').fill(`E2E ${suffix}`);
      await dialog.getByRole('button', { name: '确定', exact: true }).click();
      await waitRow(adminPage, packageName);
      packageCreated = true;

      const row = await waitRow(adminPage, packageName);
      await row.getByRole('button', { name: '分配功能', exact: true }).click();
      const featureDialog = adminPage.locator('.semi-modal-content').last();
      await featureDialog.getByText(`分配功能 — ${packageName}`).waitFor({ timeout: 15_000 });
      await featureDialog.getByRole('checkbox', { name: '工作流引擎' }).check({ force: true });
      await featureDialog.getByRole('button', { name: '确定', exact: true }).click();
      await adminPage.getByText('套餐功能已更新').waitFor({ timeout: 15_000 });
    });

    await check('套餐页面：编辑套餐名称并保存', async () => {
      const row = await waitRow(adminPage, packageName);
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      const dialog = adminPage.locator('.semi-modal-content').last();
      await dialog.getByPlaceholder('请输入套餐名称').waitFor({ timeout: 15_000 });
      const remark = dialog.getByPlaceholder('请输入备注');
      await remark.fill(`E2E edited ${suffix}`);
      await dialog.getByRole('button', { name: '确定', exact: true }).click();
      await waitRow(adminPage, `E2E edited ${suffix}`);
    });

    await check('租户页面：创建租户并初始化管理员', async () => {
      await gotoAdmin(adminPage, '/system/tenants');
      await adminPage.getByRole('columnheader', { name: '租户名称' }).waitFor({ timeout: 60_000 });
      await adminPage.getByRole('button', { name: '新增', exact: true }).click();
      const sheet = adminPage.locator('.semi-sidesheet').last();
      await sheet.locator('#name').fill(tenantName);
      await sheet.locator('#code').fill(tenantCode);
      await sheet.locator('#adminUsername').fill(tenantAdminUsername);
      await sheet.locator('#adminPassword').fill(tenantAdminPassword);
      // 绑定刚创建的套餐
      const packageSelect = sheet.locator('.semi-form-field').filter({ hasText: '租户套餐' }).locator('.semi-select');
      await packageSelect.click();
      const packageOption = adminPage.locator('.semi-select-option').filter({ hasText: packageName }).first();
      await packageOption.waitFor({ timeout: 15_000 });
      await packageOption.click();
      await packageSelect.getByText(packageName, { exact: true }).waitFor({ timeout: 10_000 });
      await sheet.getByRole('button', { name: '保存', exact: true }).click();
      const success = adminPage
        .locator('.semi-modal-content')
        .filter({ hasText: `租户「${tenantName}」管理员已初始化` });
      await success.waitFor({ timeout: 30_000 });
      await success.getByRole('button', { name: '我已保存', exact: true }).click();
      await waitRow(adminPage, tenantName);
      tenantCreated = true;
    });

    await check('租户页面：搜索、查看概览抽屉与席位上限', async () => {
      const keyword = adminPage.getByPlaceholder(/搜索/).first();
      await keyword.fill(tenantName);
      await adminPage.getByRole('button', { name: '查询', exact: true }).click();
      const row = await waitRow(adminPage, tenantName);
      await row.getByRole('button', { name: '概览', exact: true }).click();
      const sheet = adminPage.locator('.semi-sidesheet').last();
      await sheet.getByText(`租户概览 — ${tenantName}`).waitFor({ timeout: 15_000 });
      await sheet.getByText('用户用量').waitFor({ timeout: 15_000 });
      // 套餐席位上限为 8，租户未单独设置 maxUsers → 概览显示 / 8
      await sheet
        .getByText(/\/\s*8/)
        .first()
        .waitFor({ timeout: 15_000 });
      await adminPage.locator('.semi-sidesheet-close').last().click();
      await adminPage.locator('.semi-sidesheet-mask').last().waitFor({ state: 'hidden', timeout: 15_000 });
    });

    await check('平台超管租户视角切换与恢复', async () => {
      // 租户列表在登录时加载；刷新页面以获取刚创建的租户
      await adminPage.reload({ waitUntil: 'domcontentloaded' });
      await adminPage.locator('.admin-header').waitFor({ timeout: PAGE_TIMEOUT });
      const switcher = adminPage.locator('.admin-tenant-switcher');
      await switcher.click();
      const option = adminPage.locator('.semi-select-option').filter({ hasText: tenantName }).first();
      await option.waitFor({ timeout: 15_000 });
      await option.click();
      await adminPage.waitForFunction(
        (name) => document.querySelector('.admin-tenant-switcher')?.textContent?.includes(name),
        tenantName,
        { timeout: 15_000 },
      );
      // 清空恢复平台视角
      const currentSwitcher = adminPage.locator('.admin-tenant-switcher');
      await currentSwitcher.hover();
      await currentSwitcher.locator('.semi-select-clear').click();
      await adminPage.waitForFunction(
        () => !document.querySelector('.admin-tenant-switcher')?.textContent?.includes('E2E租户_'),
        undefined,
        { timeout: 15_000 },
      );
    });

    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    tenantPage.setDefaultTimeout(30_000);
    const tenantErrors = [];
    const tenantSetCookies = [];
    trackErrors(tenantPage, tenantErrors);
    trackSetCookie(tenantPage, tenantSetCookies);

    await check('租户管理员使用租户编码登录', async () => {
      await loginAdmin(tenantPage, {
        tenantCode,
        username: tenantAdminUsername,
        password: tenantAdminPassword,
      });
    });

    await check('租户管理员：平台专属页面被拒绝', async () => {
      await tenantPage.goto(`${base}/system/tenants`, { waitUntil: 'domcontentloaded' });
      await tenantPage.locator('.admin-content').waitFor({ timeout: PAGE_TIMEOUT });
      await tenantPage.getByRole('heading', { name: /没有访问权限|页面不存在|403/ }).waitFor({ timeout: 30_000 });
    });

    await check('租户管理员：系统保留角色不可编辑/删除', async () => {
      await gotoAdmin(tenantPage, '/system/roles');
      await tenantPage.getByRole('columnheader', { name: '角色名称' }).waitFor({ timeout: 60_000 });
      const row = await waitRow(tenantPage, '租户管理员');
      const editButtons = row.getByRole('button', { name: '编辑', exact: true });
      if (await editButtons.count()) throw new Error('租户管理员不应看到系统角色编辑按钮');
      const deleteButtons = row.getByRole('button', { name: '删除', exact: true });
      if (await deleteButtons.count()) throw new Error('租户管理员不应看到系统角色删除按钮');
    });

    await check('租户管理员：仅能使用套餐内功能（菜单门控）', async () => {
      // 套餐仅分配「工作流引擎」，侧边栏应显示工作流，且不应出现其他增值功能
      await gotoAdmin(tenantPage, '/');
      const navText = await tenantPage.locator('.admin-sidebar, aside').first().innerText();
      if (!navText.includes('工作流引擎')) throw new Error('已授权套餐功能未出现在租户导航中');
      if (navText.includes('会话中心')) throw new Error('未授权套餐功能出现在租户导航中');
      if (navText.includes('企业网盘')) throw new Error('未授权套餐功能出现在租户导航中');
    });

    await check('租户管理员：未授权功能页面直接访问被拒绝', async () => {
      await tenantPage.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
      await tenantPage.locator('.admin-content').waitFor({ timeout: PAGE_TIMEOUT });
      await tenantPage.getByRole('heading', { name: /没有访问权限|页面不存在|403/ }).waitFor({ timeout: 30_000 });
    });

    await check('清理：平台超管删除测试租户', async () => {
      // 切换回平台视角后清理
      await gotoAdmin(adminPage, '/system/tenants');
      const keyword = adminPage.getByPlaceholder(/搜索/).first();
      await keyword.fill(tenantName);
      await adminPage.getByRole('button', { name: '查询', exact: true }).click();
      const row = await waitRow(adminPage, tenantName);
      await row.getByRole('button', { name: '删除', exact: true }).click();
      const confirm = adminPage.locator('.semi-modal-content').last();
      await confirm.waitFor({ timeout: 15_000 });
      await confirm
        .getByRole('button', { name: /确定|确认|删除/ })
        .last()
        .click();
      await adminPage.waitForTimeout(1200);
      tenantCreated = false;
    });

    await check('清理：平台超管删除测试套餐', async () => {
      await gotoAdmin(adminPage, '/system/tenant-packages');
      const keyword = adminPage.getByPlaceholder(/搜索/).first();
      await keyword.fill(packageName);
      await adminPage.getByRole('button', { name: '查询', exact: true }).click();
      const row = await waitRow(adminPage, packageName);
      await row.getByRole('button', { name: '删除', exact: true }).click();
      const confirm = adminPage.locator('.semi-modal-content').last();
      await confirm.waitFor({ timeout: 15_000 });
      await confirm
        .getByRole('button', { name: /确定|确认|删除/ })
        .last()
        .click();
      await adminPage.waitForTimeout(1200);
      packageCreated = false;
    });

    await check('Cookie 隔离：无 Set-Cookie、浏览器无 Cookie、仅 Cookie 不能认证', async () => {
      if (adminSetCookies.length || tenantSetCookies.length) {
        throw new Error(`检测到 Set-Cookie 响应头：${[...adminSetCookies, ...tenantSetCookies].join(' | ')}`);
      }
      const cookies = [...(await adminContext.cookies()), ...(await tenantContext.cookies())];
      if (cookies.length) throw new Error(`浏览器上下文中出现 Cookie：${JSON.stringify(cookies)}`);
      const adminDocCookie = await adminPage.evaluate(() => document.cookie);
      const tenantDocCookie = await tenantPage.evaluate(() => document.cookie);
      if (adminDocCookie) throw new Error(`平台页 document.cookie 非空：${adminDocCookie}`);
      if (tenantDocCookie) throw new Error(`租户页 document.cookie 非空：${tenantDocCookie}`);

      // 即使攻击者在同一浏览器注入有效管理员 token 的 Cookie，也不能通过认证
      const adminToken = await adminPage.evaluate(() => localStorage.getItem('zenith_token'));
      if (!adminToken) throw new Error('平台页缺少 localStorage token');
      const cookieOnly = await tenantPage.request.get(`${base}/api/auth/me`, {
        headers: { Cookie: `zenith_token=${adminToken}` },
      });
      if (cookieOnly.status() !== 401) {
        throw new Error(`仅携带 Cookie 访问 /api/auth/me 期望 401，实际 ${cookieOnly.status()}`);
      }
    });

    await check('无页面脚本异常', async () => {
      if (adminErrors.length) throw new Error(`平台页异常：${adminErrors.join(' | ')}`);
      if (tenantErrors.length) throw new Error(`租户页异常：${tenantErrors.join(' | ')}`);
    });
  } finally {
    if (failed && adminPage) {
      await adminPage
        .screenshot({ path: join(tmpdir(), `e2e-multi-tenant-failure-${suffix}.png`), fullPage: true })
        .catch(() => undefined);
    }
    console.error(`E2E resources: packageCreated=${packageCreated} tenantCreated=${tenantCreated} suffix=${suffix}`);
    await browser.close();
  }

  if (failed > 0) process.exitCode = 1;
  else console.log(`多租户真实 UI E2E 全部通过（${results.length} 项）`);
}

await main();
