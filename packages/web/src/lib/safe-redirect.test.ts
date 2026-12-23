import { describe, expect, it } from 'vitest';
import { resolveSafeInternalPath } from './safe-redirect';

describe('resolveSafeInternalPath', () => {
  it('保留站内相对路径与查询串', () => {
    expect(resolveSafeInternalPath('/system/users')).toBe('/system/users');
    expect(resolveSafeInternalPath('/report?tab=1#top')).toBe('/report?tab=1#top');
    expect(resolveSafeInternalPath('  /profile  ')).toBe('/profile');
  });

  it('拒绝外链、协议相对地址与反斜杠变体', () => {
    expect(resolveSafeInternalPath('https://evil.example/phish')).toBe('/');
    expect(resolveSafeInternalPath('javascript:alert(1)')).toBe('/');
    expect(resolveSafeInternalPath('//evil.example')).toBe('/');
    expect(resolveSafeInternalPath('/\\evil.example')).toBe('/');
  });

  it('拒绝登录 / 回调回路并支持自定义兜底', () => {
    expect(resolveSafeInternalPath('/login')).toBe('/');
    expect(resolveSafeInternalPath('/login?redirect=/x')).toBe('/');
    expect(resolveSafeInternalPath('/enterprise/callback?code=x')).toBe('/');
    expect(resolveSafeInternalPath('', '/dashboard')).toBe('/dashboard');
    expect(resolveSafeInternalPath(null, '/dashboard')).toBe('/dashboard');
  });
});
