import { randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import { getSession } from '../../lib/session-manager';

const VALID_PROMPT_VALUES = new Set(['none', 'login', 'consent']);

export function parsePrompt(prompt?: string): Set<string> {
  if (!prompt?.trim()) return new Set();
  const values = prompt.trim().split(/\s+/);
  const invalid = values.find((value) => !VALID_PROMPT_VALUES.has(value));
  if (invalid) throw new HTTPException(400, { message: `prompt 参数无效：${invalid}` });
  const prompts = new Set(values);
  if (prompts.has('none') && prompts.size > 1) {
    throw new HTTPException(400, { message: 'prompt=none 不能与其他 prompt 组合使用' });
  }
  return prompts;
}

export async function currentSessionContext() {
  const user = currentUser();
  const session = user.jti ? await getSession(user.jti) : null;
  return {
    user,
    session,
    sessionId: session?.sessionId ?? user.jti ?? randomUUID(),
    authTime: session?.loginAt ?? new Date(),
    authMethods: session?.authMethods?.length ? session.authMethods : ['pwd'],
  };
}
