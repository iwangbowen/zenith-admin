import type { MpKfSession, MpMessageType } from '@zenith/shared/mp';
import { broadcastScoped } from '../../lib/ws-manager';
import logger from '../../lib/logger';

export async function notifyMpKfSession(
  type: 'mp-kf:session-new' | 'mp-kf:session-update',
  loadRecord: () => Promise<{ session: MpKfSession; tenantId: number | null } | null>,
): Promise<void> {
  try {
    const record = await loadRecord();
    if (!record) return;
    const m = record.session;
    broadcastScoped(record.tenantId, {
      type,
      payload: { id: m.id, accountId: m.accountId, status: m.status, kfId: m.kfId },
    });
  } catch (err) {
    logger.warn(`[mp-kf-session] WS 推送失败: ${(err as Error).message}`);
  }
}

export function notifyMpKfMessage(payload: {
  sessionId: number;
  accountId: number;
  openid: string;
  direction: 'in' | 'out';
  msgType: MpMessageType;
  content: string | null;
  createdAt: string;
  tenantId: number | null;
}): void {
  try {
    broadcastScoped(payload.tenantId, {
      type: 'mp-kf:session-message',
      payload: {
        sessionId: payload.sessionId,
        accountId: payload.accountId,
        direction: payload.direction,
        msgType: payload.msgType,
        createdAt: payload.createdAt,
      },
    });
  } catch {
    /* ignore */
  }
}
