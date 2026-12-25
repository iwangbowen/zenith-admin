import { describe, expect, it } from 'vitest';
import { redisTenantScope } from './redis-key-scope';

describe('redisTenantScope', () => {
  it('为租户生成稳定且互不碰撞的作用域段', () => {
    expect(redisTenantScope(1)).toBe('t:1');
    expect(redisTenantScope(12)).toBe('t:12');
    expect(redisTenantScope(1)).not.toBe(redisTenantScope(12));
  });

  it('平台 / 无租户数据使用独立 platform 段', () => {
    expect(redisTenantScope(null)).toBe('t:platform');
    expect(redisTenantScope(undefined)).toBe('t:platform');
  });
});
