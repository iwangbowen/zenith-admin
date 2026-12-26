import { useRef } from 'react';
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
  type UseQueryOptions,
} from '@tanstack/react-query';
import {
  fillPath,
  isCommandTerminal,
  resourceKeyOf,
  type AnyOperation,
  type ApiResponse,
  type BodyOf,
  type EmptyInput,
  type InputOf,
  type OutputOf,
  type ParamsSchema,
  type QueryOf,
  type ShapeInput,
} from '@zenith/shared/core';
import {
  commandContract,
  isCommandAccepted,
  type CommandAccepted,
  type CommandStatusView,
} from '@zenith/shared/platform';
import { request, type RequestOptions } from '@/utils/request';
import { LOOKUP_STALE_TIME, toQueryString, unwrap } from '@/lib/query';
import {
  clearIntentIdempotencyKey,
  directIntentStateFor,
  hasIdempotencyKeyHeader,
  isTransientCommandCode,
  operationRequiresIdempotencyKey,
  resolveIntentIdempotencyKey,
  settleIntentIdempotencyKey,
  withIntentIdempotencyKey,
  type IntentKeyState,
} from '@/lib/command-idempotency';
import {
  commandAccountKey,
  commandOperationKeyOf,
  isCommandTerminalFailure,
  markCommandTerminalFailure,
  removeCommandRecord,
  rememberCommandRecord,
  type CommandClientKey,
} from '@/lib/command-status';
import { memberRequest } from '@/member/utils/member-request';
import { approvalRequest } from '@/approval/lib/approval-request';

/**
 * 契约驱动的数据访问层。
 *
 * 所有服务端调用都由 `@zenith/shared` 的契约操作驱动：URL、方法、入参与响应类型均来自契约，
 * 页面与域 hooks 不书写路径字符串或响应泛型。
 *
 * - `api(op, input)`：单次调用，返回解包后的 `data`
 * - `apiRaw(op, input)`：单次调用，返回完整响应信封（需要 `message` / 非零 `code` 时）
 * - `apiQueryOptions(op, input)` / `useApiQuery(op, input)`：可缓存查询
 * - `useApiMutation(op)`：变更，变量即契约输入 `{ params?, query?, body? }`
 * - `useSaveMutation(createOp, updateOp)`：新增 / 编辑共用的保存，变量 `{ id?, values }`
 * - `createResourceQueries(contract)`：标准 CRUD 资源的 keys 与全套 hooks，失效契约焊死在工厂里
 */

/** 与 `@/utils/request` 及会员端 / 审批端客户端共有的最小请求接口 */
export interface ApiClient {
  get<T>(url: string, opts?: RequestOptions): Promise<ApiResponse<T>>;
  post<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<ApiResponse<T>>;
  put<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<ApiResponse<T>>;
  patch<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<ApiResponse<T>>;
  delete<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<ApiResponse<T>>;
}

export interface ApiCallOptions extends RequestOptions {
  /** 覆盖请求实例（会员端 / 审批端），默认管理端 `request` */
  client?: ApiClient;
}

/** 无输入段的操作允许省略 input */
type InputArgs<Op extends AnyOperation> =
  Record<never, never> extends InputOf<Op> ? [input?: InputOf<Op>] : [input: InputOf<Op>];

/** 只影响 URL 的输入段（params / query）；构造 URL 不需要 body */
export type UrlInputOf<Op extends AnyOperation> = (Op['params'] extends ParamsSchema
  ? { params: ShapeInput<Op['params']> }
  : EmptyInput) &
  (Op['query'] extends ParamsSchema ? { query: ShapeInput<Op['query']> } : EmptyInput);

type UrlInputArgs<Op extends AnyOperation> =
  Record<never, never> extends UrlInputOf<Op> ? [input?: UrlInputOf<Op>] : [input: UrlInputOf<Op>];

/** 契约 `headers` 段的取值：请求头只能是可直接序列化的标量 */
type HeaderValue = string | number | boolean | null | undefined;

type LooseInput =
  | { params?: Record<string, unknown>; query?: object; headers?: Record<string, HeaderValue>; body?: unknown }
  | undefined;

/**
 * 契约操作 + 输入 → 完整 URL（含查询串）。只需要 params / query 段，
 * 供 `request.postForm(urlOf(op), formData)`、`<Upload action>`、下载链接等只消费 URL 的场景使用。
 */
export function urlOf<Op extends AnyOperation>(op: Op, ...args: UrlInputArgs<Op>): string {
  const input = args[0] as LooseInput;
  return fillPath(op.fullPath, input?.params) + (input?.query ? toQueryString(input.query) : '');
}

/** 契约声明的业务请求头（输入 `headers` 段）合并到请求选项；未声明时原样返回 */
function withContractHeaders(
  options: RequestOptions,
  headers: Record<string, HeaderValue> | undefined,
): RequestOptions {
  if (!headers) return options;
  const merged = new Headers(options.headers);
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) merged.set(name, String(value));
  }
  return { ...options, headers: merged };
}

/**
 * 调用契约操作并返回完整响应信封 `{ code, message, data }`，不解包、不抛业务错误。
 * 供需要读取 `message` / 非零 `code` 或额外信封字段（如限流倒计时）的调用使用；一般场景用 `api()`。
 */
export async function apiRaw<Op extends AnyOperation>(
  op: Op,
  ...args: [...InputArgs<Op>, options?: ApiCallOptions]
): Promise<ApiResponse<OutputOf<Op>>> {
  const [rawInput, rawOptions] = splitArgs<Op>(op, args);
  if (op.kind !== 'json') {
    throw new Error(`契约操作「${op.name}」为 ${op.kind} 响应，请使用 request.download(urlOf(op, input)) 等二进制通道`);
  }
  const { client = request, ...baseOptions } = rawOptions ?? {};
  let requestOptions = withContractHeaders(baseOptions, (rawInput as LooseInput)?.headers);
  const clientKey = resolveCommandClientKey(client, requestOptions);
  const accountKey = commandAccountKey(clientKey);
  let directIntentState: IntentKeyState | null = null;
  if (operationRequiresIdempotencyKey(op) && !hasIdempotencyKeyHeader(requestOptions.headers)) {
    directIntentState = directIntentStateFor(`${clientKey}:${accountKey}:${op.command?.type ?? op.name}`);
    const key = resolveIntentIdempotencyKey(op, rawInput as never, directIntentState);
    requestOptions = withIntentIdempotencyKey(requestOptions, key) ?? requestOptions;
  }
  const settleDirect = (code: number, terminalCommand = false) => {
    if (directIntentState) settleIntentIdempotencyKey(directIntentState, code, { terminalCommand });
  };
  const url = urlOf(op, ...([rawInput] as unknown as UrlInputArgs<Op>));
  const body = (rawInput as LooseInput)?.body;
  const response =
    op.method === 'get'
      ? await client.get<OutputOf<Op>>(url, requestOptions)
      : await client[op.method]<OutputOf<Op>>(url, body, requestOptions);
  if (op.command?.execution === 'durable' && response.code === 0 && isCommandAccepted(response.data as unknown)) {
    const accepted = response.data as unknown as CommandAccepted;
    rememberCommandRecord({
      commandId: accepted.commandId,
      commandType: op.command.type,
      operationKey: commandOperationKeyOf(op),
      clientKey,
      accountKey,
      createdAt: Date.now(),
    });
    const settled = await awaitDurableCommand<OutputOf<Op>>(accepted, client, requestOptions);
    const terminal =
      isCommandTerminalFailure(settled) ||
      (settled.code !== 0 && settled.code !== 504 && !isTransientCommandCode(settled.code));
    if (settled.code === 0 || terminal) removeCommandRecord(accepted.commandId);
    settleDirect(settled.code, terminal);
    return settled;
  }
  settleDirect(response.code);
  return response;
}

export function resolveCommandClientKey(
  client: ApiClient | undefined,
  options: RequestOptions | undefined,
): CommandClientKey {
  if (options?.skipAuth) return 'public';
  const effective = client ?? request;
  if (effective === memberRequest) return 'member';
  if (effective === approvalRequest) return 'approval';
  return 'admin';
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const DURABLE_COMMAND_POLL_MS = 500;
const DURABLE_COMMAND_MAX_POLL_MS = 2000;
const DURABLE_COMMAND_MAX_WAIT_MS = 30_000;

/**
 * durable 提交返回 202 Accepted 后，有限轮询命令状态直到终态或较短等待超时；
 * 超时返回 504 且保留恢复记录，由全局 CommandRecoveryProvider 继续跟踪并在终态刷新查询缓存。
 */
async function awaitDurableCommand<T>(
  accepted: CommandAccepted,
  client: ApiClient,
  options: RequestOptions,
): Promise<ApiResponse<T>> {
  const deadline = Date.now() + DURABLE_COMMAND_MAX_WAIT_MS;
  const statusUrl = fillPath(commandContract.detail.fullPath, { id: accepted.commandId });
  let pollDelay = DURABLE_COMMAND_POLL_MS;
  for (;;) {
    const res = await client.get<CommandStatusView>(statusUrl, { ...options, silent: true });
    if (res.code !== 0) {
      if (isTransientCommandCode(res.code) && Date.now() < deadline) {
        await abortableDelay(pollDelay, options.signal ?? undefined);
        pollDelay = Math.min(Math.round(pollDelay * 1.5), DURABLE_COMMAND_MAX_POLL_MS);
        continue;
      }
      return { code: res.code, message: res.message, data: null as unknown as T };
    }
    const status = res.data;
    if (isCommandTerminal(status.status)) {
      if (status.status === 'succeeded') {
        return {
          code: 0,
          message: status.message ?? 'success',
          data: status.result as T,
        };
      }
      return markCommandTerminalFailure({
        code: status.resultStatus && status.resultStatus >= 400 ? status.resultStatus : 500,
        message: status.error ?? status.message ?? '命令执行失败',
        data: null as unknown as T,
      });
    }
    if (Date.now() >= deadline) {
      return {
        code: 504,
        message: '命令仍在处理中，请稍后重试或刷新状态查看结果',
        data: null as unknown as T,
      };
    }
    await abortableDelay(pollDelay, options.signal ?? undefined);
    pollDelay = Math.min(Math.round(pollDelay * 1.5), DURABLE_COMMAND_MAX_POLL_MS);
  }
}

/** 调用契约操作并解包 `data`；`code !== 0` 抛 `ApiError` */
export async function api<Op extends AnyOperation>(
  op: Op,
  ...args: [...InputArgs<Op>, options?: ApiCallOptions]
): Promise<OutputOf<Op>> {
  return unwrap(await apiRaw(op, ...args));
}

const INPUT_KEYS = new Set(['params', 'query', 'headers', 'body']);

function splitArgs<Op extends AnyOperation>(
  op: Op,
  args: unknown[],
): [InputOf<Op> | undefined, ApiCallOptions | undefined] {
  // 第一个参数是输入（可能省略），第二个是选项；单参数时按键集合判定：
  // 含 params / query / body 即输入；只含 headers 时，契约声明了 headers 段才视为输入（否则是请求选项）
  const [first, second] = args;
  if (args.length >= 2) return [first as InputOf<Op> | undefined, second as ApiCallOptions | undefined];
  if (first && typeof first === 'object') {
    const keys = Object.keys(first);
    const onlyInputKeys = keys.length > 0 && keys.every((k) => INPUT_KEYS.has(k));
    if ('params' in first || 'query' in first || 'body' in first || (onlyInputKeys && op.headers)) {
      return [first as InputOf<Op>, undefined];
    }
  }
  return [undefined, first as ApiCallOptions | undefined];
}

// ─── query key ───────────────────────────────────────────────────────────────

/**
 * 契约操作的 query key：`[资源键, 操作名, input?]`。
 * 省略 input 得到该操作全部查询的公共前缀（供 `invalidateQueries` / `useListSearch({ listKey })` 使用）；
 * 传部分输入（如只有 `params`）得到该输入子集的前缀，覆盖该输入下全部 query / body 变体。
 * 业务请求头不参与 key：它们不是资源身份的一部分。
 */
export function contractKey<Op extends AnyOperation>(op: Op, input?: Partial<InputOf<Op>>): readonly unknown[] {
  if (input === undefined) return [resourceKeyOf(op.basePath), op.name];
  const { headers: _headers, ...identity } = input as LooseInput & object;
  return [resourceKeyOf(op.basePath), op.name, identity];
}

type ApiQueryExtraOptions<Op extends AnyOperation, TData = OutputOf<Op>> = Omit<
  UseQueryOptions<OutputOf<Op>, Error, TData, readonly unknown[]>,
  'queryKey' | 'queryFn'
> & { requestOptions?: ApiCallOptions };

/**
 * 可缓存查询的 `queryOptions`，可直接给 `useQuery` / `queryClient.prefetchQuery` / `useQueries`。
 * `select` 允许改变数据形状（`TData`），缓存里仍是契约响应，key 不变。
 */
export function apiQueryOptions<Op extends AnyOperation, TData = OutputOf<Op>>(
  op: Op,
  ...args: [...InputArgs<Op>, options?: ApiQueryExtraOptions<Op, TData>]
) {
  const [input, options] = splitQueryArgs<Op, TData>(args);
  const { requestOptions, ...queryExtras } = options ?? {};
  return queryOptions<OutputOf<Op>, Error, TData, readonly unknown[]>({
    queryKey: contractKey(op, input),
    queryFn: () => api(op, ...([input, requestOptions] as unknown as [...InputArgs<Op>, ApiCallOptions?])),
    ...queryExtras,
  });
}

function splitQueryArgs<Op extends AnyOperation, TData>(
  args: unknown[],
): [InputOf<Op> | undefined, ApiQueryExtraOptions<Op, TData> | undefined] {
  const [first, second] = args;
  if (args.length >= 2)
    return [first as InputOf<Op> | undefined, second as ApiQueryExtraOptions<Op, TData> | undefined];
  if (first && typeof first === 'object' && ('params' in first || 'query' in first || 'body' in first)) {
    return [first as InputOf<Op>, undefined];
  }
  return [undefined, first as ApiQueryExtraOptions<Op, TData> | undefined];
}

export function useApiQuery<Op extends AnyOperation, TData = OutputOf<Op>>(
  op: Op,
  ...args: [...InputArgs<Op>, options?: ApiQueryExtraOptions<Op, TData>]
) {
  return useQuery(apiQueryOptions<Op, TData>(op, ...args));
}

// ─── mutation ────────────────────────────────────────────────────────────────

export interface ApiMutationOptions<Op extends AnyOperation, TVariables extends InputOf<Op> = InputOf<Op>> extends Omit<
  UseMutationOptions<OutputOf<Op>, Error, TVariables>,
  'mutationFn'
> {
  /** 成功后的缓存失效 / 更新；`onSuccess` 仍可用于业务副作用。第三个参数是调用方传入的完整变量（含失效上下文） */
  invalidate?: (qc: QueryClient, output: OutputOf<Op>, variables: TVariables) => void;
  requestOptions?: ApiCallOptions;
}

/** 变量里只有 params / query / headers / body 参与请求；其余字段是给 `invalidate` 用的上下文 */
function pickContractInput(variables: unknown): LooseInput {
  if (!variables || typeof variables !== 'object') return undefined;
  const input: Record<string, unknown> = {};
  for (const key of INPUT_KEYS) {
    if (key in variables) input[key] = (variables as Record<string, unknown>)[key];
  }
  return Object.keys(input).length > 0 ? (input as LooseInput) : undefined;
}

/**
 * 契约操作的 mutation：`mutate({ params, body })`，变量形状即契约输入。
 *
 * 响应为空（`okBody(null)`）而精确失效又需要契约输入之外的上下文（被移动节点的原目录、被撤销外链所属的 nodeId…）时，
 * 用第二个类型参数扩展变量：`useApiMutation<typeof op, InputOf<typeof op> & { sources: NodeRef[] }>(op, { invalidate })`；
 * 额外字段只传给 `invalidate`，不参与请求。
 */
async function executeIntentMutation<Op extends AnyOperation>(
  op: Op,
  input: LooseInput,
  intentState: IntentKeyState,
  requestOptions: ApiCallOptions | undefined,
): Promise<OutputOf<Op>> {
  const key = resolveIntentIdempotencyKey(op, input as never, intentState);
  const effectiveOptions = withIntentIdempotencyKey(requestOptions, key);
  const response = await apiRaw(op, ...([input, effectiveOptions] as unknown as [...InputArgs<Op>, ApiCallOptions?]));
  settleIntentIdempotencyKey(intentState, response.code, {
    terminalCommand: isCommandTerminalFailure(response),
  });
  return unwrap(response);
}

export function useApiMutation<Op extends AnyOperation, TVariables extends InputOf<Op> = InputOf<Op>>(
  op: Op,
  options: ApiMutationOptions<Op, TVariables> = {},
) {
  const qc = useQueryClient();
  const { invalidate, requestOptions, onSuccess, ...rest } = options;
  const intentKey = useRef<IntentKeyState>({ current: null });
  return useMutation<OutputOf<Op>, Error, TVariables>({
    mutationFn: (variables) =>
      executeIntentMutation(op, pickContractInput(variables), intentKey.current, requestOptions),
    onSuccess: (output, variables, onMutateResult, context) => {
      clearIntentIdempotencyKey(intentKey.current);
      invalidate?.(qc, output, variables);
      return onSuccess?.(output, variables, onMutateResult, context);
    },
    ...rest,
  });
}

// ─── 标准 CRUD 资源 ─────────────────────────────────────────────────────────

/** 分页载荷最小形态 */
export interface PageOf<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

type ListOp = AnyOperation & { method: 'get' };
type DetailOp = AnyOperation & { method: 'get' };
type WriteOp = AnyOperation & { method: 'post' | 'put' | 'patch' };
type RemoveOp = AnyOperation & { method: 'delete' };

// ─── 新增 / 编辑共用的保存 mutation ──────────────────────────────────────────

type IdFromParams<Op> = Op extends AnyOperation
  ? Op['params'] extends ParamsSchema
    ? ShapeInput<Op['params']> extends { id: infer TId }
      ? TId
      : number
    : number
  : never;

/**
 * 保存载荷：create 入参的部分形态。同一表单同时服务新增与编辑，必填字段由表单 rules 保证、
 * 服务端 schema 兜底校验。
 */
export type SaveValues<Op extends AnyOperation> = Partial<NonNullable<BodyOf<Op>>>;

/** 保存 mutation 的变量：无 id 走 create，有 id 走 update */
export interface SaveVariables<TId, TValues> {
  id?: TId;
  values: TValues;
}

type SaveOutput<CreateOp extends AnyOperation, UpdateOp extends AnyOperation> = OutputOf<CreateOp> | OutputOf<UpdateOp>;

export interface SaveMutationOptions<CreateOp extends WriteOp, UpdateOp extends WriteOp, TValues> extends Omit<
  UseMutationOptions<SaveOutput<CreateOp, UpdateOp>, Error, SaveVariables<IdFromParams<UpdateOp>, TValues>>,
  'mutationFn'
> {
  /** 成功后的缓存失效 / 回填；`vars.id` 为 undefined 表示这次是新增。`onSuccess` 仍可用于业务副作用 */
  invalidate?: (
    qc: QueryClient,
    saved: SaveOutput<CreateOp, UpdateOp>,
    vars: SaveVariables<IdFromParams<UpdateOp>, TValues>,
  ) => void;
  /** 同时作用于 create 与 update 两次调用 */
  requestOptions?: ApiCallOptions;
}

/**
 * 「无 id 走 create、有 id 走 update」的保存 mutation：`mutate({ id?, values })`。
 * 供 `createResourceQueries` 之外的非标准命名操作（`createRule` / `updateRule`、`slotCreate` / `slotUpdate`…）复用，
 * 缓存失效写在 `invalidate` 里，路径参数名固定为 `id`。
 * `values` 默认接受 create 或 update 入参的部分形态，仅存在于 update 入参的字段（如 `status`）同样可提交。
 */
export function useSaveMutation<
  CreateOp extends WriteOp,
  UpdateOp extends WriteOp,
  TValues = SaveValues<CreateOp> | SaveValues<UpdateOp>,
>(createOp: CreateOp, updateOp: UpdateOp, options: SaveMutationOptions<CreateOp, UpdateOp, TValues> = {}) {
  const qc = useQueryClient();
  const { invalidate, requestOptions, onSuccess, ...rest } = options;
  const intentKey = useRef<IntentKeyState>({ current: null });
  return useMutation<SaveOutput<CreateOp, UpdateOp>, Error, SaveVariables<IdFromParams<UpdateOp>, TValues>>({
    mutationFn: ({ id, values }) => {
      if (id === undefined) {
        if (!createOp) throw new Error(`契约 ${updateOp?.basePath} 未声明 create 操作`);
        return executeIntentMutation(createOp, { body: values }, intentKey.current, requestOptions);
      }
      if (!updateOp) throw new Error(`契约 ${createOp?.basePath} 未声明 update 操作`);
      return executeIntentMutation(updateOp, { params: { id }, body: values }, intentKey.current, requestOptions);
    },
    onSuccess: (saved, vars, onMutateResult, context) => {
      clearIntentIdempotencyKey(intentKey.current);
      invalidate?.(qc, saved, vars);
      return onSuccess?.(saved, vars, onMutateResult, context);
    },
    ...rest,
  });
}

/**
 * 标准 CRUD 契约组的形态约定：
 * - `list`：分页列表，`query` 含 page / pageSize，响应 `paginated(entity)`
 * - 可选 `detail`：`GET /{id}`，响应实体；未声明时实体类型取列表项
 * - `create` / `update`：`POST /` 与 `PUT /{id}`，响应实体
 * - `remove`：`DELETE /{id}`；可选 `removeBatch`：`DELETE /batch`，body `{ ids }`
 * - 可选 `all`：全量精简下拉源
 */
export interface ResourceContract {
  readonly basePath: string;
  readonly list: ListOp;
  readonly detail?: DetailOp;
  readonly create?: WriteOp;
  readonly update?: WriteOp;
  readonly remove?: RemoveOp;
  readonly removeBatch?: RemoveOp;
  readonly all?: AnyOperation;
  /** 部分域的精简下拉源命名为 options（与 all 等价，写操作后同样需要失效） */
  readonly options?: AnyOperation;
}

/** 契约组中某个可选操作的类型；未声明时为 never */
type OpAt<C, K extends string> = K extends keyof C ? (C[K] extends AnyOperation ? C[K] : never) : never;
type ListItemOf<C extends ResourceContract> = OutputOf<C['list']> extends { list: (infer T)[] } ? T : never;
/** 实体类型：detail 的响应；未声明 detail 时取列表项 */
type EntityOf<C extends ResourceContract> = [OpAt<C, 'detail'>] extends [never]
  ? ListItemOf<C>
  : OutputOf<OpAt<C, 'detail'>>;
type ListParamsOf<C extends ResourceContract> = NonNullable<QueryOf<C['list']>>;
/** 资源主键类型：依次取 detail / update / remove 操作路径参数 `id`（数值主键为 number，UUID 主键为 string） */
type IdOf<C extends ResourceContract> = [OpAt<C, 'detail'>] extends [never]
  ? [OpAt<C, 'update'>] extends [never]
    ? [OpAt<C, 'remove'>] extends [never]
      ? number
      : IdFromParams<OpAt<C, 'remove'>>
    : IdFromParams<OpAt<C, 'update'>>
  : IdFromParams<OpAt<C, 'detail'>>;
/**
 * 保存载荷：create 入参的部分形态；未声明 create 时取 update 入参。
 */
type SaveValuesOf<C extends ResourceContract> = C['create'] extends AnyOperation
  ? SaveValues<C['create']>
  : C['update'] extends AnyOperation
    ? SaveValues<C['update']>
    : never;
type LookupOf<C extends ResourceContract> = C['all'] extends AnyOperation ? OutputOf<C['all']> : never;

export interface ResourceQueryKeys<TListParams, TId = number> {
  /** 资源根：`[resourceKeyOf(basePath)]`，覆盖该契约全部操作的查询；只在全量导入等确需全域失效时使用 */
  readonly all: readonly string[];
  /** 全部列表查询的公共前缀（`contractKey(contract.list)`），用于「任意条件下的列表都失效」 */
  readonly lists: readonly unknown[];
  /** 某组条件的列表查询 key，与 `useApiQuery(contract.list, { query: params })` 同键 */
  readonly list: (params: TListParams) => readonly unknown[];
  /** 详情 key，与 `useApiQuery(contract.detail, { params: { id } })` 同键 */
  readonly detail: (id: TId | undefined) => readonly unknown[];
  /** 下拉源（全量精简列表），与 `useApiQuery(contract.all)` 同键 */
  readonly lookup: readonly unknown[];
}

export interface CreateResourceQueriesOptions<C extends ResourceContract> {
  /** 保存成功后的额外失效（跨域联动） */
  readonly onSaved?: (qc: QueryClient, saved: EntityOf<C>) => void;
  /** 删除成功后的额外失效 */
  readonly onDeleted?: (qc: QueryClient, ids: IdOf<C>[]) => void;
  readonly listStaleTime?: number;
  readonly requestOptions?: ApiCallOptions;
}

interface ResourceQueriesBase<C extends ResourceContract> {
  readonly keys: ResourceQueryKeys<ListParamsOf<C>, IdOf<C>>;
  readonly useList: (params: ListParamsOf<C>, enabled?: boolean) => ReturnType<typeof useQuery<PageOf<EntityOf<C>>>>;
  /** 无 id 走 create，有 id 走 update；成功后失效列表、详情与下拉源 */
  readonly useSave: () => ReturnType<typeof useMutation<EntityOf<C>, Error, { id?: IdOf<C>; values: SaveValuesOf<C> }>>;
  /** 单条走 remove，多条走 removeBatch（未声明时并发逐条删除）；成功后移除详情缓存并失效列表 */
  readonly useDelete: () => ReturnType<typeof useMutation<null, Error, IdOf<C>[]>>;
  readonly useLookup: (enabled?: boolean) => ReturnType<typeof useQuery<LookupOf<C>>>;
}

/** 契约声明了 detail 时才提供 `useDetail` */
export type ResourceQueries<C extends ResourceContract> = ResourceQueriesBase<C> &
  ([OpAt<C, 'detail'>] extends [never]
    ? Record<never, never>
    : { readonly useDetail: (id: IdOf<C> | undefined, enabled?: boolean) => ReturnType<typeof useQuery<EntityOf<C>>> });

export function createResourceQueries<const C extends ResourceContract>(
  contract: C,
  options: CreateResourceQueriesOptions<C> = {},
): ResourceQueries<C> {
  const { onSaved, onDeleted, listStaleTime, requestOptions } = options;
  const prefix = [resourceKeyOf(contract.basePath)];
  // 与 useApiQuery / apiQueryOptions 同一套 key：工厂之外按契约操作预取 / 失效时天然命中同一缓存
  const keys: ResourceQueryKeys<ListParamsOf<C>, IdOf<C>> = {
    all: prefix,
    lists: contractKey(contract.list),
    list: (params) => contractKey(contract.list, { query: params } as unknown as InputOf<C['list']>),
    detail: (id) =>
      contract.detail
        ? contractKey(contract.detail, { params: { id } } as unknown as InputOf<DetailOp>)
        : [...prefix, 'detail', id],
    lookup: contract.all ? contractKey(contract.all) : [...prefix, 'all'],
  };
  const call = <Op extends AnyOperation>(op: Op, input?: InputOf<Op>) =>
    api(op, ...([input, requestOptions] as unknown as [...InputArgs<Op>, ApiCallOptions?]));

  function invalidateCommon(qc: QueryClient) {
    void qc.invalidateQueries({ queryKey: keys.lists });
    if (contract.all) void qc.invalidateQueries({ queryKey: keys.lookup });
    if (contract.options) void qc.invalidateQueries({ queryKey: contractKey(contract.options) });
  }

  function useList(params: ListParamsOf<C>, enabled = true) {
    return useQuery({
      queryKey: keys.list(params),
      queryFn: () =>
        call(contract.list, { query: params } as unknown as InputOf<C['list']>) as Promise<PageOf<EntityOf<C>>>,
      // 翻页 / 改条件时保留上一页数据，避免表格闪空
      placeholderData: keepPreviousData,
      staleTime: listStaleTime,
      enabled,
    });
  }

  function useDetail(id: IdOf<C> | undefined, enabled = true) {
    return useQuery({
      queryKey: keys.detail(id),
      queryFn: () => {
        if (!contract.detail) throw new Error(`契约 ${contract.basePath} 未声明 detail 操作`);
        return call(contract.detail, { params: { id } } as unknown as InputOf<DetailOp>) as Promise<EntityOf<C>>;
      },
      enabled: enabled && id !== undefined && Boolean(contract.detail),
    });
  }

  function useSave() {
    return useSaveMutation(contract.create as WriteOp, contract.update as WriteOp, {
      requestOptions,
      invalidate: (qc, saved) => {
        void qc.invalidateQueries({ queryKey: keys.detail((saved as { id: IdOf<C> }).id) });
        invalidateCommon(qc);
        onSaved?.(qc, saved as EntityOf<C>);
      },
    });
  }

  function useDelete() {
    const qc = useQueryClient();
    return useMutation<null, Error, IdOf<C>[]>({
      mutationFn: async (ids) => {
        if (ids.length > 1 && contract.removeBatch) {
          await call(contract.removeBatch, { body: { ids } } as InputOf<RemoveOp>);
          return null;
        }
        if (!contract.remove) throw new Error(`契约 ${contract.basePath} 未声明 remove 操作`);
        await Promise.all(ids.map((id) => call(contract.remove as RemoveOp, { params: { id } } as InputOf<RemoveOp>)));
        return null;
      },
      onSuccess: (_data, ids) => {
        // 详情缓存必须移除而非失效：失效会让已删除记录在下次挂载时重新请求并 404
        for (const id of ids) qc.removeQueries({ queryKey: keys.detail(id) });
        invalidateCommon(qc);
        onDeleted?.(qc, ids);
      },
    });
  }

  function useLookup(enabled = true) {
    return useQuery({
      queryKey: keys.lookup,
      queryFn: () => {
        if (!contract.all) throw new Error(`契约 ${contract.basePath} 未声明 all 操作`);
        return call(contract.all) as Promise<LookupOf<C>>;
      },
      staleTime: LOOKUP_STALE_TIME,
      enabled: enabled && Boolean(contract.all),
    });
  }

  // 未声明 detail 的契约在类型上不暴露 useDetail；运行时对象保持同一形状以便 hooks 调用顺序恒定
  return { keys, useList, useDetail, useSave, useDelete, useLookup } as unknown as ResourceQueries<C>;
}
