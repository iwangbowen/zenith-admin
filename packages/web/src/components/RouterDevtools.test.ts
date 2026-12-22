import { describe, expect, it } from 'vitest';
import { isRouterDevtoolsEnabled } from './RouterDevtools';

describe('isRouterDevtoolsEnabled', () => {
  it('requires both development mode and the explicit query parameter', () => {
    expect(isRouterDevtoolsEnabled('?tanstack-devtools', true)).toBe(true);
    expect(isRouterDevtoolsEnabled('?foo=1&tanstack-devtools=1', true)).toBe(true);
    expect(isRouterDevtoolsEnabled('?other=1', true)).toBe(false);
    expect(isRouterDevtoolsEnabled('', true)).toBe(false);
    expect(isRouterDevtoolsEnabled('?tanstack-devtools', false)).toBe(false);
  });
});
