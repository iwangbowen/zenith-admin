import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { emailSendLogs, inAppMessages, notificationDispatches, notificationOutbox } from '../../db/schema';
import { getNotificationDispatchContent } from './notification-dispatch-content.service';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  hasPermission: vi.fn(),
  tenantScope: vi.fn(),
}));
vi.mock('../../db', () => ({ db: { select: () => ({ from: mocks.from }) } }));
vi.mock('../../lib/context', () => ({ hasPermission: mocks.hasPermission }));
vi.mock('../../lib/tenant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tenant')>()),
  tenantScope: mocks.tenantScope,
}));

const dispatch = {
  id: 24,
  tenantId: 12,
  channel: 'inapp',
  decision: 'sent',
  outboxId: 16,
  providerMsgId: '47',
  recipientType: 'user',
  recipientId: 3,
  eventKey: 'wiki.doc.commented',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.from.mockReturnValue({ where: mocks.where });
  mocks.where.mockReturnValue({ limit: mocks.limit });
  mocks.hasPermission.mockResolvedValue(true);
});

describe('notification dispatch content', () => {
  it('reads the actual station message by dispatch ID, linked ID, tenant, recipient and event', async () => {
    mocks.limit
      .mockResolvedValueOnce([dispatch])
      .mockResolvedValueOnce([{ title: '已保存标题', content: '当时发送的内容' }]);
    await expect(getNotificationDispatchContent(24)).resolves.toEqual({
      status: 'available',
      source: 'original',
      format: 'text',
      title: '已保存标题',
      content: '当时发送的内容',
    });
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([notificationDispatches, inAppMessages]);
    expect(mocks.tenantScope).toHaveBeenCalledWith(notificationDispatches);
    expect(mocks.hasPermission).toHaveBeenCalledWith('system:in-app-message:list');
    const { params } = new PgDialect().sqlToQuery(mocks.where.mock.calls[1][0]);
    expect(params).toEqual([47, 12, 3, 'wiki.doc.commented', 'system']);
  });

  it('reads the stored attempt for failed email and removes active content', async () => {
    mocks.limit.mockResolvedValueOnce([{ ...dispatch, channel: 'email', decision: 'failed' }]).mockResolvedValueOnce([
      {
        subject: '邮件主题',
        content:
          '<p>邮件正文</p><a href="https://example.invalid">退订</a><img src="https://example.invalid/image.png">',
      },
    ]);
    await expect(getNotificationDispatchContent(24)).resolves.toEqual({
      status: 'available',
      source: 'original',
      format: 'html',
      title: '邮件主题',
      content: '<p>邮件正文</p>退订',
    });
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([notificationDispatches, emailSendLogs]);
    expect(mocks.hasPermission).toHaveBeenCalledWith('system:email-send-log:list');
    expect(new PgDialect().sqlToQuery(mocks.where.mock.calls[1][0]).params).toEqual([47, 12, 3, 'system', 'failed']);
  });

  it('shows unavailable when the linked original was cleaned up', async () => {
    mocks.limit.mockResolvedValueOnce([dispatch]).mockResolvedValueOnce([]);
    await expect(getNotificationDispatchContent(24)).resolves.toEqual({ status: 'unavailable' });
    expect(mocks.from).not.toHaveBeenCalledWith(notificationOutbox);
  });

  it('renders saved variables for an unsent notice and labels the result as a preview', async () => {
    mocks.limit
      .mockResolvedValueOnce([{ ...dispatch, channel: 'email', decision: 'suppressed', providerMsgId: null }])
      .mockResolvedValueOnce([{ vars: { docTitle: '操作手册', summary: '请补充说明' }, channelOptions: null }]);
    await expect(getNotificationDispatchContent(24)).resolves.toMatchObject({
      status: 'available',
      source: 'preview',
      content: expect.stringContaining('请补充说明'),
    });
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([notificationDispatches, notificationOutbox]);
  });

  it('rejects inaccessible dispatches and missing channel permissions before querying any source content', async () => {
    mocks.limit.mockResolvedValueOnce([]);
    await expect(getNotificationDispatchContent(24)).rejects.toMatchObject({ status: 404 });
    mocks.limit.mockResolvedValueOnce([dispatch]);
    mocks.hasPermission.mockResolvedValue(false);
    await expect(getNotificationDispatchContent(24)).rejects.toMatchObject({ status: 403 });
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([notificationDispatches, notificationDispatches]);
  });
});
