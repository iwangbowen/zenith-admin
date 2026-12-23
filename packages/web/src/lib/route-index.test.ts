import { describe, expect, it } from 'vitest';
import { createRouteIndex } from './route-index';

describe('createRouteIndex', () => {
  it('matches static buckets and keeps params', () => {
    const routes = [
      { path: '/system/users', id: 'users' },
      { path: '/system/roles/:id', id: 'role' },
      { path: '/drive/admin/governance', id: 'governance' },
    ];
    const index = createRouteIndex(routes);
    expect(index.match('/system/users')).toEqual([{ route: routes[0], params: {} }]);
    expect(index.match('/system/roles/12')).toEqual([{ route: routes[1], params: { id: '12' } }]);
    expect(index.match('/drive/admin/governance')).toEqual([{ route: routes[2], params: {} }]);
    expect(index.match('/missing')).toEqual([]);
  });

  it('falls back to generic patterns and preserves original priority order', () => {
    const routes = [
      { path: '/:section/:id', id: 'generic' },
      { path: '/users/:id', id: 'static' },
      { path: '*', id: 'splat' },
    ];
    const index = createRouteIndex(routes);
    const matches = index.match('/users/42');
    expect(matches.map((match) => match.route.id)).toEqual(['generic', 'static', 'splat']);
    expect(matches[0]?.params).toEqual({ section: 'users', id: '42' });
    expect(matches[1]?.params).toEqual({ id: '42' });
    expect(matches[2]?.params).toEqual({ '*': 'users/42' });
  });

  it('is case insensitive for static buckets and handles root/trailing slash', () => {
    const routes = [
      { path: '/Users/', id: 'users' },
      { path: '/', id: 'root' },
    ];
    const index = createRouteIndex(routes);
    expect(index.match('/users')).toEqual([{ route: routes[0], params: {} }]);
    expect(index.match('/')).toEqual([{ route: routes[1], params: {} }]);
  });
});
