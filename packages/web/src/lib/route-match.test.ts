import { describe, expect, it } from 'vitest';
import { matchPath, matchRoutePath } from './route-match';

describe('route-match', () => {
  it('matches static paths exactly', () => {
    expect(matchRoutePath('/system/users', '/system/users')).toEqual({});
    expect(matchRoutePath('/system/users', '/system/users/')).toEqual({});
    expect(matchRoutePath('/system/users', '/system/users/detail')).toBeNull();
    expect(matchRoutePath('/system/users', '/system/roles')).toBeNull();
  });

  it('extracts named params and decodes values', () => {
    expect(matchRoutePath('/workflow/designer/:id', '/workflow/designer/42')).toEqual({ id: '42' });
    expect(matchRoutePath('/report/fill/:code', '/report/fill/%E6%B5%8B%E8%AF%95')).toEqual({ code: '测试' });
    expect(matchRoutePath('/workflow/designer/:id', '/workflow/designer')).toBeNull();
  });

  it('supports matchPath options and case sensitivity', () => {
    expect(matchPath({ path: '/system/:section', end: true }, '/system/users')).toEqual({ section: 'users' });
    expect(matchPath({ path: '/System/Users' }, '/system/users')).toEqual({});
    expect(matchPath({ path: '/System/Users', caseSensitive: true }, '/system/users')).toBeNull();
  });
});
