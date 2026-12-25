import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { describe, expect, it } from 'vitest';
import {
  notificationMatrixGroupSchema,
  notificationPolicyContract,
  notificationPolicyEventSchema,
  notificationPreferenceContract,
  notificationDispatchContentSchema,
} from '@zenith/shared/messaging';
import { mockNotificationDispatches, mockNotificationOutboxes } from './data/entity-subjects';
import { mockInAppMessages } from './data/in-app-messages';
import { notificationPoliciesHandlers, notificationPreferencesHandlers } from './handlers/notification-policies';
import { mockAccessToken } from './utils/auth';

const eventKey = 'wiki.doc.commented';
const channel = 'email';
const platform = mockAccessToken('admin');
const tenant = mockAccessToken('admin', 2);

async function call(op: { fullPath: string; method: string }, token: string, body?: unknown) {
  const request = new Request(`${MOCK_ORIGIN}${op.fullPath}`, {
    method: op.method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(op.method !== 'get' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const handler of [...notificationPoliciesHandlers, ...notificationPreferencesHandlers]) {
    const result = await handler.run({ request, requestId: 'notification-settings-test' });
    if (result?.response) return result.response;
  }
  throw new Error(`No handler matched ${op.fullPath}`);
}

describe('Demo notification settings', () => {
  it('reads a linked inbox message and reports unavailable after its removal', async () => {
    const response = await call(notificationPolicyContract.testFire, platform, { eventKey });
    expect(response.status).toBe(200);
    const outboxId = (await response.json()).data.outboxId;
    const dispatch = mockNotificationDispatches.find((row) => row.outboxId === outboxId)!;
    const contentOp = {
      ...notificationPolicyContract.dispatchContent,
      fullPath: notificationPolicyContract.dispatchContent.fullPath.replace('{id}', String(dispatch.id)),
    };
    try {
      const message = mockInAppMessages.find((row) => String(row.id) === dispatch.providerMsgId)!;
      const content = await call(contentOp, platform);
      expect(notificationDispatchContentSchema.parse((await content.json()).data)).toMatchObject({
        status: 'available',
        source: 'original',
        title: message.title,
        content: message.content,
      });
      expect((await call(contentOp, tenant)).status).toBe(404);

      mockInAppMessages.splice(mockInAppMessages.indexOf(message), 1);
      const missing = await call(contentOp, platform);
      expect(notificationDispatchContentSchema.parse((await missing.json()).data)).toEqual({ status: 'unavailable' });
    } finally {
      mockNotificationDispatches.splice(mockNotificationDispatches.indexOf(dispatch), 1);
      const outbox = mockNotificationOutboxes.find((row) => row.id === outboxId)!;
      mockNotificationOutboxes.splice(mockNotificationOutboxes.indexOf(outbox), 1);
    }
  });

  it('shares tenant policy, inherited locks and recipient filtering with the personal matrix', async () => {
    const policy = { eventKey, channel, enabled: true, locked: true };
    const tenantOverride = { ...policy, enabled: false, locked: false };
    try {
      expect((await call(notificationPolicyContract.saveOverride, platform, policy)).status).toBe(200);
      const readPolicy = async () =>
        notificationPolicyEventSchema
          .array()
          .parse((await (await call(notificationPolicyContract.events, tenant)).json()).data);
      const readMatrix = async () =>
        notificationMatrixGroupSchema
          .array()
          .parse((await (await call(notificationPreferenceContract.matrix, tenant)).json()).data)
          .flatMap((group) => group.events);
      const channelFrom = <T extends { key: string; channels: { channel: string }[] }>(events: T[]) =>
        events.find((event) => event.key === eventKey)?.channels.find((cell) => cell.channel === channel);

      const events = await readPolicy();
      const matrix = await readMatrix();
      expect(channelFrom(events)).toMatchObject({ defaultEnabled: true, defaultLocked: true, override: null });
      expect(channelFrom(matrix)).toMatchObject({ enabled: true, locked: true });
      expect(events.some((event) => event.key === 'member.lifecycle.onboarding')).toBe(true);
      expect(matrix.some((event) => event.key === 'member.lifecycle.onboarding')).toBe(false);
      const blocked = await call(notificationPreferenceContract.saveMatrix, tenant, {
        items: [{ eventKey, channel, enabled: false }],
      });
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
