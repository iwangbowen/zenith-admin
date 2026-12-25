import type { JwtPayload } from '../../../middleware/auth';
import type { MemberJwtPayload } from '../../../middleware/member-auth';
import { currentUserOrNull, runWithCurrentUser } from '../../context';
import { currentMemberOrNull, runWithCurrentMember } from '../../member-context';

type ContextLike = { get: (key: string) => unknown };

export interface StoredCommandActor {
  readonly user?: JwtPayload | null;
  readonly member?: MemberJwtPayload | null;
  readonly openPrincipal?: unknown;
  readonly iotDevice?: unknown;
}

/** 在 HTTP accept 阶段快照调用方身份，加密存入 effect payload；Worker 执行时恢复上下文。 */
export function captureCommandActor(c?: ContextLike): StoredCommandActor {
  const openPrincipal = c?.get('openPrincipal');
  const iotDevice = c?.get('iotDevice');
  return {
    user: currentUserOrNull() ?? null,
    member: currentMemberOrNull() ?? null,
    ...(openPrincipal ? { openPrincipal } : {}),
    ...(iotDevice ? { iotDevice } : {}),
  };
}

export async function runWithStoredCommandActor<T>(
  actor: StoredCommandActor | null | undefined,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (actor?.member) return runWithCurrentMember(actor.member, fn);
  if (actor?.user) return runWithCurrentUser(actor.user, fn);
  return fn();
}

export type { JwtPayload, MemberJwtPayload };
