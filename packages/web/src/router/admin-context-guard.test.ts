import { describe, expect, it, vi } from 'vitest';
import { isNotFound } from '@tanstack/react-router';
import type { Menu } from '@zenith/shared/identity';
import { createAdminContextRouteGuard } from './admin-context-guard';
import type { AppRouterContext } from './app-shell-context';

function menu(name: string, path = `/menu/${name}`, children: Menu[] = []): Menu {
  return {
    id: 1,
    parentId: 0,
    name,
    title: name,
    path,
    component: 'DemoPage',
    sort: 1,
    status: 'enabled',
    type: 'menu',
    visible: true,
    children,
  } as unknown as Menu;
}

function createContext(
  options: {
    menus?: Menu[];
    permissions?: string[];
    authMissing?: boolean;
  } = {},
) {
  const ensureQueryData = vi.fn(async () => options.menus ?? []);
  const context = {
    queryClient: { ensureQueryData },
    auth: options.authMissing ? null : { permissions: options.permissions ?? [] },
  } as unknown as AppRouterContext;
  return { context, ensureQueryData };
}

async function expectNotFound(run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    expect(isNotFound(error)).toBe(true);
    return;
  }
  throw new Error('expected notFound');
}

describe('createAdminContextRouteGuard', () => {
  it('allows routes when owner menu and permission are both satisfied', async () => {
    const { context, ensureQueryData } = createContext({
      menus: [menu('WorkflowLaunchpad')],
      permissions: ['workflow:instance:create'],
    });
    await expect(createAdminContextRouteGuard('/workflow/launch/:definitionId')({ context })).resolves.toBeUndefined();
    expect(ensureQueryData).toHaveBeenCalledTimes(1);
  });

  it('allows nested owner menus and wildcard permissions', async () => {
    const { context } = createContext({
      menus: [menu('Workflow', '/workflow', [menu('WorkflowLaunchpad', '/workflow/launch')])],
      permissions: ['*'],
    });
    await expect(createAdminContextRouteGuard('/workflow/launch/:definitionId')({ context })).resolves.toBeUndefined();
  });

  it('allows ownerless routes with any matching permission even without menus', async () => {
    const { context } = createContext({ menus: [], permissions: ['workflow:task:handle'] });
    await expect(createAdminContextRouteGuard('/workflow/instance/:id')({ context })).resolves.toBeUndefined();
  });

  it('rejects when the owner menu is not assigned', async () => {
    const { context } = createContext({
      menus: [menu('OtherMenu')],
      permissions: ['workflow:instance:create'],
    });
    await expectNotFound(() => createAdminContextRouteGuard('/workflow/launch/:definitionId')({ context }));
  });

  it('rejects when the required permission is missing or auth is absent', async () => {
    const missingPermission = createContext({
      menus: [menu('WorkflowLaunchpad')],
      permissions: ['workflow:definition:list'],
    });
    await expectNotFound(() =>
      createAdminContextRouteGuard('/workflow/launch/:definitionId')({ context: missingPermission.context }),
    );

    const authMissing = createContext({
      menus: [menu('WorkflowLaunchpad')],
      authMissing: true,
    });
    await expectNotFound(() =>
      createAdminContextRouteGuard('/workflow/launch/:definitionId')({ context: authMissing.context }),
    );
  });

  it('rejects unknown patterns without querying menus', async () => {
    const { context, ensureQueryData } = createContext({ permissions: ['*'] });
    await expectNotFound(() => createAdminContextRouteGuard('/unknown/path')({ context }));
    expect(ensureQueryData).not.toHaveBeenCalled();
  });
});
