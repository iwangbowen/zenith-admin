import { beforeEach, describe, expect, it } from 'vitest';
import { rememberEnterprisePending, takeEnterprisePending } from './enterprise-pending';

describe('enterprise-pending', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('同一标签页写入后可一次性取出', () => {
    rememberEnterprisePending({ state: 's-1', providerId: 7, tenantCode: 'tenant_a', redirectTo: '/system/users' });
    expect(takeEnterprisePending()).toEqual({
      state: 's-1',
      providerId: 7,
      tenantCode: 'tenant_a',
      redirectTo: '/system/users',
    });
    expect(takeEnterprisePending()).toBeNull();
  });

  it('非法 JSON 或缺失必需字段视为无效并消费掉', () => {
    sessionStorage.setItem('zenith_enterprise_pending', '{bad json');
    expect(takeEnterprisePending()).toBeNull();
    expect(sessionStorage.getItem('zenith_enterprise_pending')).toBeNull();

    sessionStorage.setItem('zenith_enterprise_pending', JSON.stringify({ state: 's', providerId: 'x' }));
    expect(takeEnterprisePending()).toBeNull();
  });
});
