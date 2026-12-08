import { describe, expect, it } from 'vitest';
import {
  notificationMatrixGroupSchema,
  notificationPolicyContract,
  notificationPolicyEventSchema,
  notificationPreferenceContract,
} from '@zenith/shared/messaging';
import { notificationPoliciesHandlers, notificationPreferencesHandlers } from './handlers/notification-policies';
import { mockAccessToken } from './utils/auth';

const eventKey = 'wiki.doc.commented';
const channel = 'email';
const platform = mockAccessToken('admin');
const tenant = mockAccessToken('admin', 2);

async function call(op: { fullPath: string; method: string }, token: string, body?: unknown) {
  const request = new Request(`${window.location.origin}${op.fullPath}`, {
    method: op.method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const handler of [...notificationPoliciesHandlers, ...notificationPreferencesHandlers]) {
    const result = await handler.run({ request, requestId: 'notification-settings-test' });
    if (result?.response) return result.response;
  }
  throw new Error(`No handler matched ${op.fullPath}`);
}

describe('Demo notification settings', () => {
  it('shares tenant policy, inherited locks and recipient filtering with the personal matrix', async () => {
    const policy = { eventKey, channel, enabled: true, locked: true };
    const tenantOverride = { ...policy, enabled: false, locked: false };
    try {
      expect((await call(notificationPolicyContract.saveOverride, platform, policy)).status).toBe(200);
      const readPolicy = async () => notificationPolicyEventSchema.array()
        .parse((await (await call(notificationPolicyContract.events, tenant)).json()).data);
      const readMatrix = async () => notificationMatrixGroupSchema.array()
        .parse((await (await call(notificationPreferenceContract.matrix, tenant)).json()).data).flatMap(group => group.events);
      const channelFrom = <T extends { key: string; channels: { channel: string }[] }>(events: T[]) =>
        events.find(event => event.key === eventKey)?.channels.find(cell => cell.channel === channel);

      const events = await readPolicy();
      const matrix = await readMatrix();
      expect(channelFrom(events)).toMatchObject({ defaultEnabled: true, defaultLocked: true, override: null });
      expect(channelFrom(matrix)).toMatchObject({ enabled: true, locked: true });
      expect(events.some(event => event.key === 'member.lifecycle.onboarding')).toBe(true);
      expect(matrix.some(event => event.key === 'member.lifecycle.onboarding')).toBe(false);
      const blocked = await call(notificationPreferenceContract.saveMatrix, tenant, { items: [{ eventKey, channel, enabled: false }] });
      expect(blocked.status).toBe(400);

      expect((await call(notificationPolicyContract.saveOverride, tenant, tenantOverride)).status).toBe(200);
      expect(channelFrom(await readMatrix())).toMatchObject({ enabled: false, locked: false });
      expect((await call(notificationPolicyContract.resetOverride, tenant, { eventKey, channel })).status).toBe(200);
      expect(channelFrom(await readMatrix())).toMatchObject({ enabled: true, locked: true });
    } finally {
      await call(notificationPolicyContract.resetOverride, tenant, { eventKey, channel });
      await call(notificationPolicyContract.resetOverride, platform, { eventKey, channel });
    }
  });
});
