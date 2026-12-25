import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationOverrideLookup } from '@zenith/shared/messaging';
import { runWithCurrentUser } from '../../lib/context/principal';
import { listNotificationPolicyEvents } from './notification-policies.service';
import { getMyNotificationMatrix, saveMyNotificationPreferences } from './notification-preferences.service';

const mocks = vi.hoisted(() => ({
  loadOverrides: vi.fn(),
  readPreferences: vi.fn(),
  deletePreference: vi.fn(),
  savePreference: vi.fn(),
  savePreferenceValues: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock('./notification-overrides', () => ({ loadNotificationOverrides: mocks.loadOverrides }));
vi.mock('./notification-outbox.service', () => ({ notify: vi.fn() }));
vi.mock('../../db', () => ({
  db: {
    select: () => ({ from: () => ({ where: mocks.readPreferences }) }),
    transaction: mocks.transaction,
  },
}));

const eventKey = 'wiki.doc.commented';
const item = { eventKey, channel: 'email', enabled: false } as const;
const platformAdmin = { userId: 1, username: 'admin', roles: ['super_admin'], tenantId: null };
const tenantAdmin = { ...platformAdmin, viewingTenantId: 10 };
const memberOnlyKeys = ['member.lifecycle.onboarding', 'member.lifecycle.expiring', 'marketing.award.won'];

async function policyChannel() {
  const events = await listNotificationPolicyEvents();
  return events.find((event) => event.key === eventKey)?.channels.find((cell) => cell.channel === 'email');
}

async function preferenceChannel() {
  const groups = await getMyNotificationMatrix();
  return groups
    .flatMap((group) => group.events)
    .find((event) => event.key === eventKey)
    ?.channels.find((cell) => cell.channel === 'email');
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readPreferences.mockResolvedValue([]);
  mocks.loadOverrides.mockResolvedValue(() => undefined);
  mocks.transaction.mockImplementation(async (run) =>
    run({
      delete: () => ({ where: mocks.deletePreference }),
      insert: () => ({
        values: (values: unknown) => {
          mocks.savePreferenceValues(values);
          return { onConflictDoUpdate: mocks.savePreference };
        },
      }),
    }),
  );
});

describe('notification settings and policy', () => {
  it('uses the switched tenant for both reading and saving personal preferences', async () => {
    const lookup: NotificationOverrideLookup = (tenantId, key, channel) =>
      tenantId === 10 && key === eventKey && channel === item.channel ? { enabled: true, locked: true } : undefined;
    mocks.loadOverrides.mockResolvedValue(lookup);

    await runWithCurrentUser(tenantAdmin, async () => {
      expect(await policyChannel()).toMatchObject({ override: { enabled: true, locked: true } });
      expect(await preferenceChannel()).toMatchObject({ enabled: true, defaultEnabled: true, locked: true });
      await expect(saveMyNotificationPreferences({ items: [item] })).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('管理员统一管理'),
      });
      expect(mocks.loadOverrides.mock.calls).toEqual([[10], [10], [10]]);
      expect(mocks.deletePreference).not.toHaveBeenCalled();
      expect(mocks.savePreference).not.toHaveBeenCalled();
    });

    await runWithCurrentUser(platformAdmin, async () => {
      expect(await preferenceChannel()).toMatchObject({ enabled: false, locked: false });
      await expect(saveMyNotificationPreferences({ items: [item] })).resolves.toBeUndefined();
      expect(mocks.loadOverrides).toHaveBeenLastCalledWith(null);
      expect(mocks.deletePreference).toHaveBeenCalledOnce();
    });
  });

  it('inherits platform enablement and locking until the tenant explicitly overrides them', async () => {
    const platform = { enabled: true, locked: true };
    const tenant = { enabled: false, locked: false };
    let hasTenantOverride = false;
    const lookup: NotificationOverrideLookup = (tenantId, key, channel) => {
      if (key !== eventKey || channel !== item.channel) return undefined;
      if (tenantId === null) return platform;
      if (tenantId === 10 && hasTenantOverride) return tenant;
      return undefined;
    };
    mocks.loadOverrides.mockResolvedValue(lookup);
    mocks.readPreferences.mockResolvedValue([{ eventKey, channel: item.channel, enabled: false }]);

    await runWithCurrentUser(tenantAdmin, async () => {
      expect(await policyChannel()).toMatchObject({ defaultEnabled: true, defaultLocked: true, override: null });
      expect(await preferenceChannel()).toMatchObject({ enabled: true, locked: true });
      await expect(saveMyNotificationPreferences({ items: [item] })).rejects.toMatchObject({ status: 400 });

      hasTenantOverride = true;
      expect(await policyChannel()).toMatchObject({ defaultLocked: true, override: tenant });
      expect(await preferenceChannel()).toMatchObject({ enabled: false, locked: false });
      await expect(saveMyNotificationPreferences({ items: [{ ...item, enabled: true }] })).resolves.toBeUndefined();
      expect(mocks.savePreference).toHaveBeenCalledOnce();
    });
  });

  it('writes preferences only for the current authenticated user recipient', async () => {
    const userA = { userId: 101, username: 'user-a', roles: ['tenant_admin'], tenantId: 5 };
    const userB = { userId: 202, username: 'user-b', roles: ['tenant_admin'], tenantId: 5 };
    for (const user of [userA, userB]) {
      mocks.savePreferenceValues.mockClear();
      mocks.savePreference.mockClear();
      await runWithCurrentUser(user, () => saveMyNotificationPreferences({ items: [{ ...item, enabled: true }] }));
      expect(mocks.savePreferenceValues).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientType: 'user',
          recipientId: user.userId,
          eventKey,
          channel: 'email',
          enabled: true,
        }),
      );
      expect(mocks.savePreference).toHaveBeenCalledOnce();
    }
  });

  it('keeps member-only events in policy and excludes them from user preference writes', async () => {
    mocks.readPreferences.mockResolvedValue([{ eventKey: memberOnlyKeys[0], channel: 'inapp', enabled: false }]);
    await runWithCurrentUser(platformAdmin, async () => {
      const policyKeys = (await listNotificationPolicyEvents()).map((event) => event.key);
      const preferenceKeys = (await getMyNotificationMatrix()).flatMap((group) =>
        group.events.map((event) => event.key),
      );
      expect(policyKeys).toEqual(expect.arrayContaining(memberOnlyKeys));
      expect(preferenceKeys).toContain(eventKey);
      for (const key of memberOnlyKeys) {
        expect(preferenceKeys).not.toContain(key);
        await expect(
          saveMyNotificationPreferences({ items: [{ eventKey: key, channel: 'inapp', enabled: false }] }),
        ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('不适用于当前账号') });
      }
      expect(mocks.savePreference).not.toHaveBeenCalled();
      expect(mocks.deletePreference).not.toHaveBeenCalled();
    });
  });
});
