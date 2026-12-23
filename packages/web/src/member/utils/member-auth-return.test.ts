import { describe, expect, it } from 'vitest';
import {
  memberAuthSearch,
  memberReturnFromHash,
  memberReturnFromSearch,
  safeMemberReturnTo,
} from './member-auth-return';

describe('会员登录回跳', () => {
  it('保留会员页面及活动详情的参数、锚点和邀请码', () => {
    for (const target of ['/wallet?tab=recharges#latest', '/promotions/42?source=message', '/?invite=ABC']) {
      expect(memberReturnFromHash(`#${target}`)).toBe(target);
      expect(memberReturnFromSearch(memberAuthSearch(target))).toBe(target);
    }
  });

  it('登录及重置密码期间保留原始目标', () => {
    const search = memberAuthSearch('/contributions/edit?id=9');
    expect(memberReturnFromHash(`#/login${search}`)).toBe('/contributions/edit?id=9');
    expect(memberReturnFromHash(`#/forgot-password${search}`)).toBe('/contributions/edit?id=9');
  });

  it('拒绝外部地址、非会员路由和认证循环', () => {
    for (const target of [
      '//other.test',
      'https://other.test',
      '/\\other.test',
      '/wallet/../login',
      '/%2Fwallet',
      '/login',
      '/admin',
      '/wallet\n',
    ]) {
      expect(safeMemberReturnTo(target)).toBeNull();
      expect(memberAuthSearch(target)).toBe('');
    }
  });
});
