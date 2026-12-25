import { registerCommandEffectHandler } from '../../lib/command-kernel/worker';
import { runWithStoredCommandActor, type StoredCommandActor } from '../../lib/command-kernel/effects/actor';

export interface PayloadCommandInput {
  readonly params?: Record<string, unknown>;
  readonly query?: Record<string, unknown>;
  readonly body?: Record<string, unknown>;
}

export interface PayloadCommandEnvelope {
  readonly input?: PayloadCommandInput;
  readonly actor?: StoredCommandActor | null;
  readonly clientIp?: string;
  readonly headers?: { readonly session?: string };
}

export interface PayloadEffectContext {
  readonly input: PayloadCommandInput;
  readonly actor: StoredCommandActor | null;
  readonly clientIp?: string;
  readonly headers: { readonly session?: string };
  readonly commandId: string;
  readonly effectKey: string;
}

/**
 * 注册通用 payload effect：调用方接受阶段只写输入快照，Worker 恢复操作者身份后执行域服务。
 * handler 的返回值作为命令最终结果 data 回放给轮询方。
 */
export function registerPayloadEffect(
  effectType: string,
  handler: (ctx: PayloadEffectContext) => Promise<unknown> | unknown,
): void {
  registerCommandEffectHandler(effectType, async ({ commandId, effectKey, payload }) => {
    const envelope = (payload ?? {}) as PayloadCommandEnvelope;
    const data = await runWithStoredCommandActor(envelope.actor ?? null, () =>
      handler({
        input: envelope.input ?? {},
        actor: envelope.actor ?? null,
        clientIp: envelope.clientIp,
        headers: envelope.headers ?? {},
        commandId,
        effectKey,
      }),
    );
    return { data: data ?? null };
  });
}

export function inputParams(input: PayloadCommandInput): Record<string, unknown> {
  return (input.params ?? {}) as Record<string, unknown>;
}

export function inputQuery(input: PayloadCommandInput): Record<string, unknown> {
  return (input.query ?? {}) as Record<string, unknown>;
}

export function inputBody(input: PayloadCommandInput): Record<string, unknown> {
  return (input.body ?? {}) as Record<string, unknown>;
}
