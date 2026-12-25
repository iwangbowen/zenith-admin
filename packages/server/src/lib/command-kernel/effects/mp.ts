import { registerCommandEffectHandler } from '../worker';
import { runWithStoredCommandActor, type StoredCommandActor } from './actor';
import { createMpQrcode } from '../../../services/mp/mp-qrcode.service';
import { previewMpBroadcast, sendMpBroadcast } from '../../../services/mp/mp-broadcast.service';

type ActorPayload = { actor?: StoredCommandActor | null };

export function registerMpCommandEffects(): void {
  registerCommandEffectHandler('mp.qrcode.create', async ({ payload }) => {
    const p = payload as ActorPayload & { input: Parameters<typeof createMpQrcode>[0] };
    const result = await runWithStoredCommandActor(p.actor, () => createMpQrcode(p.input));
    return { data: result, resourceRef: { type: 'mp.qrcode', id: result.id } };
  });

  registerCommandEffectHandler('mp.broadcast.send', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number };
    const result = await runWithStoredCommandActor(p.actor, () => sendMpBroadcast(p.id));
    return { data: result, resourceRef: { type: 'mp.broadcast', id: p.id } };
  });

  registerCommandEffectHandler('mp.broadcast.preview', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; openid: string };
    await runWithStoredCommandActor(p.actor, () => previewMpBroadcast(p.id, p.openid));
    return { data: null, resourceRef: { type: 'mp.broadcast', id: p.id } };
  });
}
