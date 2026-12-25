import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  looksMasked,
  maskAtPath,
  sensitiveKeyOf,
  type AnyOperation,
  type SensitiveFieldRef,
} from '@zenith/shared/core';
import { getPolicyMap, resolveEffectivePolicy, resolveMaskDecisions, type FieldMaskDecision } from './policies';
import { registerOperationSensitivity } from './registry';

/**
 * 契约路由的脱敏边界。
 *
 * 响应侧：在 Response 出口按契约声明的敏感字段路径与当前查看者的策略决策打码——
 * 脱敏对所有契约路由默认生效，service 与 Command Kernel 都只处理原始业务结果。
 * 请求侧：写操作的请求体若在敏感字段上携带「像脱敏输出」的值（`138****1234`），
 * 一律 400 拒绝。
 */

type Handler = (c: Context) => Response | Promise<Response>;

interface BoundaryPlan {
  readonly responseRefs: readonly SensitiveFieldRef[];
  /** 请求体顶层键 → 对应的响应实体字段（同名即视为同一字段） */
  readonly bodyRefs: readonly SensitiveFieldRef[];
}

function bodyShapeKeys(op: AnyOperation): Set<string> {
  const body = op.body as { _zod?: { def?: { type?: string; shape?: Record<string, unknown> } } } | undefined;
  let def = body?._zod?.def;
  // 请求体常经 superRefine / transform 包装为 pipe，取输入侧对象
  while (def && def.type === 'pipe') {
    def = (def as { in?: { _zod?: { def?: typeof def } } }).in?._zod?.def;
  }
  return new Set(def?.type === 'object' && def.shape ? Object.keys(def.shape) : []);
}

export function planBoundary(op: AnyOperation): BoundaryPlan | null {
  const responseRefs = registerOperationSensitivity(op);
  if (responseRefs.length === 0) return null;
  const writable = op.method !== 'get' && op.method !== 'delete' && op.body !== undefined;
  const keys = writable ? bodyShapeKeys(op) : new Set<string>();
  // 只有「响应即实体」（字段位于载荷顶层）的写操作，请求体字段才与响应字段同名对应
  const bodyRefs = responseRefs.filter((ref) => ref.path.length === 1 && keys.has(ref.path[0]));
  return { responseRefs, bodyRefs };
}

async function rejectMaskedEchoes(c: Context, refs: readonly SensitiveFieldRef[]): Promise<void> {
  const validated = (c.req as unknown as { valid: (target: 'json') => unknown }).valid('json');
  if (!validated || typeof validated !== 'object') return;
  const body = validated as Record<string, unknown>;
  const map = await getPolicyMap();
  for (const ref of refs) {
    const value = body[ref.path[0]];
    if (typeof value !== 'string') continue;
    const effective = resolveEffectivePolicy(ref, map.get(sensitiveKeyOf(ref)));
    if (looksMasked(value, effective.maskType, effective.customRule)) {
      throw new HTTPException(400, { message: `「${ref.label}」是脱敏后的值，请重新输入完整内容或留空保持不变` });
    }
  }
}

function maskData(data: unknown, decisions: readonly FieldMaskDecision[]): unknown {
  let masked = data;
  for (const { ref, decision } of decisions) masked = maskAtPath(masked, ref.path, decision);
  return masked;
}

/** 按当前查看者权限对业务结果执行响应脱敏；命令首次响应、回放与状态查询共用。 */
export async function applyDataMaskingToData(op: AnyOperation, data: unknown): Promise<unknown> {
  if (data === null || data === undefined) return data;
  const refs = registerOperationSensitivity(op);
  if (refs.length === 0) return data;
  const decisions = await resolveMaskDecisions(refs);
  if (decisions.length === 0) return data;
  return maskData(data, decisions);
}

async function applyDecisionsToResponse(res: Response, decisions: readonly FieldMaskDecision[]): Promise<Response> {
  const contentType = res.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) return res;
  let parsed: unknown;
  try {
    parsed = await res.clone().json();
  } catch {
    return res;
  }
  const body = parsed as { code?: unknown; data?: unknown } | null;
  if (!body || typeof body !== 'object' || body.code !== 0 || body.data === undefined || body.data === null) return res;
  const masked = maskData(body.data, decisions);
  if (masked === body.data) return res;
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  headers.set('Content-Type', 'application/json; charset=UTF-8');
  return new Response(JSON.stringify({ ...body, data: masked }), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/** 为契约路由 handler 施加请求侧回写保护与响应侧脱敏；无敏感字段的操作原样返回 */
export function withDataMasking<H extends Handler>(op: AnyOperation, handler: H): H {
  const plan = planBoundary(op);
  if (!plan) return handler;
  const guarded: Handler = async (c) => {
    if (plan.bodyRefs.length > 0) await rejectMaskedEchoes(c, plan.bodyRefs);
    const decisions = await resolveMaskDecisions(plan.responseRefs);
    const res = await handler(c);
    if (decisions.length === 0) return res;
    return applyDecisionsToResponse(res, decisions);
  };
  return guarded as H;
}
