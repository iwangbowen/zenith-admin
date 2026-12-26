/**
 * 契约 → Hono 路由适配。
 *
 * 路由文件只提供 `middleware` 与 `handler`，方法 / 路径 / 入参 schema / 响应 schema /
 * security / tags 全部来自 `@zenith/shared` 的契约对象；OpenAPI 文档因此与前端调用、MSW mock
 * 同源。`commonErrorResponses` 与统一响应信封由本模块统一施加，路由文件无需再写。
 *
 * ```ts
 * const listRoute = defineContractRoute(tenantContract.list, {
 *   middleware: [authMiddleware, platformAdminMiddleware],
 *   handler: async (c) => c.json(okBody(await listTenants(c.req.valid('query'))), 200),
 * });
 * ```
 */
import {
  createRoute,
  defineOpenAPIRoute,
  z,
  type OpenAPIRoute,
  type RouteConfig,
  type RouteHandler,
  type RouteHook,
} from '@hono/zod-openapi';
import type { Context, MiddlewareHandler } from 'hono';
import {
  accessPermissions,
  accessPlatformOnly,
  isMultipart,
  MULTIPART_CONTENT_TYPE,
  type AnyOperation,
  type ContractStatusResponse,
  type MultipartBody,
  type OperationAudit,
  type ParamsSchema,
  type SecurityScheme,
} from '@zenith/shared/core';
import { IOT_SIGN_HEADER, IOT_SN_HEADER, IOT_TIMESTAMP_HEADER } from '@zenith/shared/iot';
import { isLicenseFeatureKey } from '@zenith/shared/licensing';
import { OPEN_SIGNATURE_HEADERS } from '@zenith/shared/open-platform';
import { commandAcceptedSchema } from '@zenith/shared/platform';
import { authMiddleware } from '../middleware/auth';
import { guard, type AuditLogOptions } from '../middleware/guard';
import { platformAdminOnly } from '../middleware/platform-admin';
import { withDataMasking } from './data-mask/boundary';
import {
  autoDurableCommandAccept,
  wrapDurableCommandRoute,
  wrapSyncCommandRoute,
  type DurableCommandAcceptHandler,
} from './command-kernel/route';
import type { CommandActorContext } from './command-kernel/context';
import type { CommandRunContext, DurableCommandAcceptResult } from './command-kernel/execute';
import { licenseFeatureGate } from './licensing';
import { tenantFeatureGate } from '../middleware/tenant-feature';
import { apiResponse, commonErrorResponses, jsonContent, okCsv, okExcel, okFile } from './openapi-schemas';
import type { ApiAccessOperationContext } from './api-access-log';
import { readRouteFact, tagMiddleware } from './route-facts';

/**
 * 契约凭证类型对应的 OpenAPI securitySchemes 组件（`BearerAuth` 为全局默认方案，由 app.ts 注册）。
 * 契约路由引用到的方案都在这里声明，app.ts 装配时整体注册。
 */
export const CONTRACT_SECURITY_SCHEMES = {
  MemberBearerAuth: {
    type: 'http',
    scheme: 'bearer',
    description: '会员登录令牌（会员前台）',
  },
  IotDeviceSignature: {
    type: 'apiKey',
    in: 'header',
    name: IOT_SIGN_HEADER,
    description: `设备 HMAC 签名（基于原始请求体）；须同时携带 ${IOT_SN_HEADER} 与 ${IOT_TIMESTAMP_HEADER}`,
  },
  OpenGatewayToken: {
    type: 'http',
    scheme: 'bearer',
    description: '开放平台 OAuth2 access_token',
  },
  OpenGatewaySignature: {
    type: 'apiKey',
    in: 'header',
    name: OPEN_SIGNATURE_HEADERS.signature,
    description: `AppKey + HMAC 签名；须同时携带 ${OPEN_SIGNATURE_HEADERS.appKey} / ${OPEN_SIGNATURE_HEADERS.timestamp} / ${OPEN_SIGNATURE_HEADERS.nonce}`,
  },
} as const;

/** 契约凭证类型 → OpenAPI security 要求；数组内多项为「任一满足即可」 */
const SECURITY_REQUIREMENTS: Record<SecurityScheme, Array<Record<string, string[]>>> = {
  none: [],
  bearer: [{ BearerAuth: [] }],
  'member-bearer': [{ MemberBearerAuth: [] }],
  'device-signature': [{ IotDeviceSignature: [] }],
  'open-gateway': [{ OpenGatewayToken: [] }, { OpenGatewaySignature: [] }],
};

type JsonBody<B extends z.ZodType> = {
  readonly content: { readonly 'application/json': { readonly schema: B } };
  readonly required: true;
};

type MultipartRequestBody<B extends z.ZodType> = {
  readonly content: { readonly 'multipart/form-data': { readonly schema: B } };
  readonly required: true;
};

/** 由契约推导 `createRoute` 的 request 段；未声明的段不出现 */
type RequestFor<Op extends AnyOperation> = Record<never, never> &
  (Op['params'] extends ParamsSchema ? { params: Op['params'] } : unknown) &
  (Op['query'] extends ParamsSchema ? { query: Op['query'] } : unknown) &
  (Op['headers'] extends ParamsSchema ? { headers: Op['headers'] } : unknown) &
  (Op['body'] extends MultipartBody
    ? { body: MultipartRequestBody<Op['body']> }
    : Op['body'] extends z.ZodType
      ? { body: JsonBody<Op['body']> }
      : unknown);

type JsonSuccess<R extends z.ZodType> = {
  200: { content: { 'application/json': { schema: ReturnType<typeof apiResponse<R>> } }; description: string };
};

type SseSuccess = { 200: { content: { 'text/event-stream': { schema: z.ZodString } }; description: string } };

/** 由契约推导成功响应段 */
type SuccessFor<Op extends AnyOperation> = Op['kind'] extends 'json'
  ? JsonSuccess<Op['response']>
  : Op['kind'] extends 'excel'
    ? ReturnType<typeof okExcel>
    : Op['kind'] extends 'csv'
      ? ReturnType<typeof okCsv>
      : Op['kind'] extends 'file'
        ? ReturnType<typeof okFile>
        : SseSuccess;

type SuccessResponseFor<Op extends AnyOperation> = SuccessFor<Op> extends { 200: infer Response } ? Response : never;

type StatusResponsesFor<Op extends AnyOperation> = Op['statusResponses'] extends readonly (infer Status extends
  ContractStatusResponse)[]
  ? {
      [ResponseStatus in Status as ResponseStatus['status']]: Omit<SuccessResponseFor<Op>, 'description'> & {
        description: ResponseStatus['description'];
      };
    }
  : Record<never, never>;

type ExtraResponses = Record<number, { description: string; content?: Record<string, { schema: z.ZodType }> }>;

export type RouteOptions<M extends readonly MiddlewareHandler[], Extra extends ExtraResponses> = {
  /**
   * 路由级中间件。登录令牌（bearer）操作：自动门禁（认证 → 平台超管 → 功能门控 / 权限 / 审计）之后追加的中间件；
   * 公开 / 会员令牌 / 设备签名 / 开放网关等非 bearer 操作：凭证校验 / 限流链，随后自动追加契约声明的 License 门控
   */
  readonly middleware?: M;
  /** 认证之前执行的中间件（限流 / IP 白名单等）；仅对 bearer 操作的自动门禁生效 */
  readonly preAuth?: readonly MiddlewareHandler[];
  /** 契约之外的额外响应（如 `conflictResponse`） */
  readonly responses?: Extra;
  /** 不进入 OpenAPI 文档 */
  readonly hide?: boolean;
};

/** 契约 + 路由选项推导出的 `RouteConfig` 精确类型（供 handler 入参 / 响应类型推导） */
export type RouteOf<Op extends AnyOperation, M extends readonly MiddlewareHandler[], Extra extends ExtraResponses> = {
  method: Op['method'];
  path: Op['path'];
  tags: string[];
  summary: string;
  description?: string;
  deprecated?: boolean;
  security: Array<Record<string, string[]>>;
  middleware: [...M];
  hide?: boolean;
  request: RequestFor<Op>;
  responses: SuccessFor<Op> & StatusResponsesFor<Op> & typeof commonErrorResponses & Extra;
};

/**
 * 契约推导出的路由类型对泛型 `Op` 而言是未求值的条件类型，无法直接满足 `RouteConfig` 约束；
 * 经条件分发后，具体契约实例化出的路由类型才进入 hono 的 handler / hook 类型推导。
 */
type HandlerFor<R> = R extends RouteConfig ? RouteHandler<R> : never;
type HookFor<R> = R extends RouteConfig ? RouteHook<R> : never;
type Registered<R> = R extends RouteConfig ? OpenAPIRoute<R> : never;

function commandHeaders(op: AnyOperation): Record<string, z.ZodType> | null {
  const mode = op.command?.idempotency;
  if (mode !== 'required' && mode !== 'derived') return null;
  const existing = op.headers as z.ZodObject<z.ZodRawShape> | undefined;
  if (existing?.shape['idempotency-key']) return null;
  const extra = z.string().trim().optional().meta({
    description: '标准幂等键（16–128 位 URL 安全字符）；同一意图重试复用，服务端按命令类型与规范化请求指纹回放',
  });
  if (!existing) return { 'idempotency-key': extra };
  return { ...existing.shape, 'idempotency-key': extra };
}

function buildRequest(op: AnyOperation): RouteConfig['request'] {
  const request: NonNullable<RouteConfig['request']> = {};
  if (op.params) request.params = op.params;
  if (op.query) request.query = op.query;
  const headers = commandHeaders(op);
  if (headers) request.headers = z.object(headers);
  else if (op.headers) request.headers = op.headers;
  if (op.body) {
    request.body = isMultipart(op.body)
      ? { content: { [MULTIPART_CONTENT_TYPE]: { schema: op.body } }, required: true }
      : { content: jsonContent(op.body), required: true };
  }
  return request;
}

function buildSuccess(op: AnyOperation): RouteConfig['responses'] {
  switch (op.kind) {
    case 'excel':
      return okExcel(op.summary);
    case 'csv':
      return okCsv(op.summary);
    case 'file':
      return okFile(op.summary);
    case 'sse':
      return { 200: { content: { 'text/event-stream': { schema: op.response } }, description: op.summary } };
    default:
      return { 200: { content: jsonContent(apiResponse(op.response)), description: op.summary } };
  }
}

/**
 * Status metadata reuses the successful response content while documenting the
 * alternate status and description declared by the shared contract.
 */
function buildStatusResponses(op: AnyOperation): RouteConfig['responses'] {
  const success = buildSuccess(op);
  const successResponse = success[200];
  const statusResponses: readonly ContractStatusResponse[] = op.statusResponses;
  if (!successResponse || statusResponses.length === 0) return {};
  return Object.fromEntries(
    statusResponses.map(({ status, description }) => [status, { ...successResponse, description }]),
  );
}

/** durable 命令契约统一补充 202 Accepted 响应文档（data 为 CommandAccepted）。 */
function buildAcceptedResponse(op: AnyOperation): RouteConfig['responses'] {
  if (op.command?.execution !== 'durable') return {};
  return {
    202: {
      content: jsonContent(apiResponse(commandAcceptedSchema)),
      description: '命令已受理（异步执行），可通过命令状态接口查询结果',
    },
  };
}

function toAuditLogOptions(audit: OperationAudit): AuditLogOptions {
  return {
    description: audit.description,
    ...(audit.module ? { module: audit.module } : {}),
    ...(audit.recordBody === false ? { recordBody: false } : {}),
    ...(audit.recordResponseBody === false ? { recordResponseBody: false } : {}),
  };
}

/**
 * 按契约 `access` 装配门禁链：preAuth → authMiddleware → [平台超管] → guard(权限 / 审计 / 功能门控) → 路由追加中间件。
 * 非 bearer 操作先执行路由提供的凭证校验中间件，再追加契约声明的 License 门控。
 */
export function resolveRouteMiddleware(
  op: AnyOperation,
  options: Pick<RouteOptions<readonly MiddlewareHandler[], ExtraResponses>, 'middleware' | 'preAuth'>,
): MiddlewareHandler[] {
  const explicit = [...(options.middleware ?? [])];
  if (op.feature !== undefined && !isLicenseFeatureKey(op.feature)) {
    throw new Error(
      `契约 feature 不是已登记的 License 功能：${op.feature}（${op.method.toUpperCase()} ${op.fullPath}）`,
    );
  }
  if (op.security !== 'bearer') {
    if (options.preAuth?.length)
      throw new Error(`preAuth 只对登录令牌（bearer）操作生效：${op.method.toUpperCase()} ${op.fullPath}`);
    if (op.feature && isLicenseFeatureKey(op.feature)) explicit.push(licenseFeatureGate(op.feature));
    if (!op.public) {
      explicit.push(tenantFeatureGate(op.feature && isLicenseFeatureKey(op.feature) ? op.feature : undefined));
    }
    return explicit;
  }
  if (op.access === undefined) {
    // defineContract 已在构造期拒绝；这里兜底防止绕过契约组直接使用 op.xxx() 产物
    throw new Error(`登录令牌操作缺少 access 声明：${op.method.toUpperCase()} ${op.fullPath}`);
  }
  const chain: MiddlewareHandler[] = [...(options.preAuth ?? []), authMiddleware];
  const platformOnly = accessPlatformOnly(op.access);
  if (platformOnly)
    chain.push(platformAdminOnly(platformOnly === 'multi-tenant' ? { onlyInMultiTenant: true } : undefined));
  const permission = accessPermissions(op.access);
  const audit = op.audit ? toAuditLogOptions(op.audit) : undefined;
  chain.push(tenantFeatureGate(op.feature && isLicenseFeatureKey(op.feature) ? op.feature : undefined));
  const guardOptions = {
    ...(permission.length > 0 ? { permission } : {}),
    ...(audit ? { audit } : {}),
    ...(op.feature && isLicenseFeatureKey(op.feature) ? { feature: op.feature } : {}),
  };
  if (Object.keys(guardOptions).length > 0) chain.push(guard(guardOptions));
  return [...chain, ...explicit];
}

/** 契约操作 → `createRoute()` 配置 */
export function toRoute<
  Op extends AnyOperation,
  const M extends readonly MiddlewareHandler[],
  const Extra extends ExtraResponses = Record<never, never>,
>(op: Op, options: RouteOptions<M, Extra>): RouteOf<Op, M, Extra> {
  const [firstMiddleware, ...restMiddleware] = resolveRouteMiddleware(op, options);
  // Wrap the real first gate and retain its fact: CSRF and runtime permission checks
  // inspect the first matched endpoint handler to recognize Bearer-only APIs.
  const metadataMiddleware: MiddlewareHandler = async (c, next) => {
    c.set('apiAccessOperation', {
      operationKey: `${op.method.toUpperCase()} ${op.fullPath}`,
      operationName: op.summary,
      module: op.audit?.module ?? op.tags[0] ?? null,
      operationType: op.method.toUpperCase(),
      recordBody: op.audit?.recordBody !== false,
    } satisfies ApiAccessOperationContext);
    return firstMiddleware ? firstMiddleware(c, next) : next();
  };
  const fact = readRouteFact(firstMiddleware);
  if (fact) tagMiddleware(metadataMiddleware, fact);
  const config: RouteConfig = {
    method: op.method,
    path: op.path,
    tags: [...op.tags],
    summary: op.summary,
    ...(op.description ? { description: op.description } : {}),
    ...(op.deprecated ? { deprecated: true } : {}),
    security: SECURITY_REQUIREMENTS[op.security],
    middleware: [metadataMiddleware, ...restMiddleware],
    ...(options.hide ? { hide: true } : {}),
    request: buildRequest(op),
    responses: {
      ...buildSuccess(op),
      ...buildStatusResponses(op),
      ...buildAcceptedResponse(op),
      ...commonErrorResponses,
      ...(options.responses ?? {}),
    },
  };
  // 运行时对象按契约逐字段构造；精确类型由 RouteOf 静态推导（createRoute 的泛型约束无法在
  // 未实例化的条件类型上求值，此处是全仓唯一一处需要显式断言的地方）
  return createRoute(config as never) as unknown as RouteOf<Op, M, Extra>;
}

export type ContractRouteDefinition<
  Op extends AnyOperation,
  M extends readonly MiddlewareHandler[],
  Extra extends ExtraResponses,
> = RouteOptions<M, Extra> & {
  /** `c.req.valid('param' | 'query' | 'json')` 与 `c.json(okBody(...), 200)` 均按契约类型检查 */
  readonly handler: NoInfer<HandlerFor<RouteOf<Op, M, Extra>>>;
  readonly hook?: NoInfer<HookFor<RouteOf<Op, M, Extra>>>;
  /** 公开 / Webhook 等无登录路由显式解析可信租户与调用方作用域，避免命令落入默认 system/tenantless。 */
  readonly resolveContext?: (
    c: Parameters<HandlerFor<RouteOf<Op, M, Extra>>>[0],
  ) => Promise<CommandActorContext> | CommandActorContext;
};

/**
 * 由契约定义一条路由：等价于 `defineOpenAPIRoute({ route: toRoute(op, options), handler })`，
 * 产物直接交给 `router.openapiRoutes([...] as const)`。
 *
 * 响应 schema 含 `sensitive()` 字段的 JSON 操作会自动套上数据脱敏边界（`lib/data-mask/boundary.ts`）：
 * 出口按查看者策略打码，写操作拒绝把脱敏值回写；契约上标 `unmasked: true` 的自视图端点除外。
 */
export function defineContractRoute<
  Op extends AnyOperation,
  const M extends readonly MiddlewareHandler[] = readonly [],
  const Extra extends ExtraResponses = Record<never, never>,
>(op: Op, def: ContractRouteDefinition<Op, M, Extra>): Registered<RouteOf<Op, M, Extra>> {
  const { middleware, preAuth, responses, hide, handler, resolveContext, hook } = def;
  if (op.command?.execution === 'durable') {
    throw new Error(
      `durable Command 必须使用 defineDurableContractRoute / defineAutoDurableContractRoute：${op.method.toUpperCase()} ${op.fullPath}`,
    );
  }
  const route = toRoute(op, { middleware, preAuth, responses, hide });
  const commandHandler = wrapSyncCommandRoute(
    op,
    handler as unknown as (c: Context) => Response | Promise<Response>,
    resolveContext as never,
  );
  const masked = withDataMasking(op, commandHandler);
  // 同 toRoute：泛型 Op 下 RouteOf 无法静态满足 RouteConfig 约束，具体实例的类型由返回类型给出
  return defineOpenAPIRoute({
    route: route as RouteConfig,
    handler: masked as never,
    hook: hook as never,
  }) as unknown as Registered<RouteOf<Op, M, Extra>>;
}

export type DurableRouteDefinition<
  Op extends AnyOperation,
  M extends readonly MiddlewareHandler[],
  Extra extends ExtraResponses,
> = Omit<ContractRouteDefinition<Op, M, Extra>, 'handler'> & {
  /** 只写入命令账本、领域初始状态与 effects；外部调用必须交给 Worker 的 effect handler。 */
  readonly accept: (
    c: Parameters<HandlerFor<RouteOf<Op, M, Extra>>>[0],
    ctx: CommandRunContext,
  ) => Promise<DurableCommandAcceptResult>;
};

export type AutoDurableRouteDefinition<
  Op extends AnyOperation,
  M extends readonly MiddlewareHandler[],
  Extra extends ExtraResponses,
> = Omit<DurableRouteDefinition<Op, M, Extra>, 'accept'> & {
  /** 在受理事务内执行的同步预检 / 受理前审计快照；不得调用外部系统或执行最终业务副作用。 */
  readonly prepare?: (
    c: Parameters<HandlerFor<RouteOf<Op, M, Extra>>>[0],
    ctx: CommandRunContext,
  ) => Promise<void> | void;
};

/**
 * 显式注册使用统一 payload effect 的 durable 路由。
 * prepare 在命令受理事务内同步执行，用于资源存在性与审计前快照校验。
 */
export function defineAutoDurableContractRoute<
  Op extends AnyOperation,
  const M extends readonly MiddlewareHandler[] = readonly [],
  const Extra extends ExtraResponses = Record<never, never>,
>(op: Op, def: AutoDurableRouteDefinition<Op, M, Extra> = {}): Registered<RouteOf<Op, M, Extra>> {
  if (op.command?.execution !== 'durable') {
    throw new Error(`auto durable 路由只接受 durable Command：${op.method.toUpperCase()} ${op.fullPath}`);
  }
  const { prepare, ...rest } = def;
  const autoAccept = autoDurableCommandAccept(op);
  return defineDurableContractRoute(op, {
    ...rest,
    accept: async (c, ctx) => {
      if (prepare) await prepare(c, ctx);
      return autoAccept(c, ctx);
    },
  } as DurableRouteDefinition<Op, M, Extra>);
}

/**
 * 由契约定义一条 durable 命令路由：只执行 accept 并返回 202 Accepted；
 * 幂等键、请求指纹冲突、命令状态查询与 Worker 副作用由 Command Kernel 统一承担。
 */
export function defineDurableContractRoute<
  Op extends AnyOperation,
  const M extends readonly MiddlewareHandler[] = readonly [],
  const Extra extends ExtraResponses = Record<never, never>,
>(op: Op, def: DurableRouteDefinition<Op, M, Extra>): Registered<RouteOf<Op, M, Extra>> {
  const { middleware, preAuth, responses, hide, accept, resolveContext, hook } = def;
  if (op.command?.execution !== 'durable') {
    throw new Error(`durable 路由必须声明 execution: 'durable'：${op.method.toUpperCase()} ${op.fullPath}`);
  }
  const route = toRoute(op, { middleware, preAuth, responses, hide });
  const commandHandler = wrapDurableCommandRoute(
    op,
    accept as unknown as DurableCommandAcceptHandler,
    resolveContext as never,
  );
  const masked = withDataMasking(op, commandHandler);
  return defineOpenAPIRoute({
    route: route as RouteConfig,
    handler: masked as never,
    hook: hook as never,
  }) as unknown as Registered<RouteOf<Op, M, Extra>>;
}
