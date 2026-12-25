import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 多租户 Cookie 隔离门禁：
 *
 * 当前系统所有会话凭证均存放在同源 localStorage 中，通过 Authorization: Bearer 传递；
 * 服务端不写入任何 Cookie，避免 Domain 写宽（例如 .example.com）后在不同租户子域间串会话。
 *
 * 如果未来确实需要 Cookie（例如同源之外的刷新令牌），必须同时：
 * 1. 显式设计租户隔离的 Cookie 名称 / Path / Domain（禁止跨子域通配 Domain）；
 * 2. 完成跨租户浏览器回归，更新本白名单并说明隔离依据。
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SOURCE_ROOTS = ['packages/server/src', 'packages/web/src', 'packages/shared/src', 'packages/analytics-sdk/src'];

const FORBIDDEN_COOKIE_WRITE_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'hono/cookie 写入', pattern: /\bsetCookie\s*\(/ },
  { name: 'hono/cookie 删除', pattern: /\bdeleteCookie\s*\(/ },
  { name: 'document.cookie 赋值', pattern: /document\.cookie\s*=/ },
  { name: 'Set-Cookie 响应头写入', pattern: /\.(?:header|set|append)\s*\(\s*['"]set-cookie['"]/i },
  { name: 'hono/cookie 导入', pattern: /from\s+['"]hono\/cookie['"]/ },
];

const ALLOWED_PRODUCTION_FILES = new Set<string>([]);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'test-utils') continue;
      out.push(...listSourceFiles(full));
    } else if (
      /\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name) &&
      !/\.(?:test|spec)\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('Cookie 多租户隔离门禁', () => {
  it('生产代码不写入任何 Cookie，也不依赖 Cookie 作为会话凭证', () => {
    const findings: string[] = [];
    for (const root of SOURCE_ROOTS) {
      for (const file of listSourceFiles(join(ROOT, root))) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        if (ALLOWED_PRODUCTION_FILES.has(rel)) continue;
        const source = readFileSync(file, 'utf8');
        for (const { name, pattern } of FORBIDDEN_COOKIE_WRITE_PATTERNS) {
          if (pattern.test(source)) findings.push(`${rel}: ${name}`);
        }
      }
    }
    expect(findings).toEqual([]);
  });

  it('管理员 / 会员认证中间件只读取 Authorization Bearer，不接受 Cookie 回退', () => {
    for (const file of ['packages/server/src/middleware/auth.ts', 'packages/server/src/middleware/member-auth.ts']) {
      const source = readFileSync(join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/\bcookie\b/i);
      expect(source).toContain('Bearer ');
    }
  });
});
