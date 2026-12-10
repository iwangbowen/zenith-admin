/**
 * 应用装配核心——纯函数，无副作用。
 *
 * 生产入口传入完整领域集合；领域契约测试传入子集，两者复用同一中间件、门禁和错误处理。
 * 此处不启动服务器、worker、subscriber 或采样器。每个子集 App 持有独立的 OpenAPI 缓存。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { timing } from 'hono/timing';
import { httpInstrumentationMiddleware } from '@hono/otel';
import { prometheus } from '@hono/prometheus';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { requestId } from 'hono/request-id';
import { bodyLimit } from 'hono/body-limit';
import { timeout } from 'hono/timeout';
import { except } from 'hono/combine';
import { HTTPException } from 'hono/http-exception';
import { contextStorage } from 'hono/context-storage';
import { swaggerUI } from '@hono/swagger-ui';
import { Registry } from '@prometheus-io/client';
import { OPEN_SIGNATURE_HEADERS } from '@zenith/shared/open-platform';
import { pinoHttp, type HttpLogger } from 'pino-http';
import { STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import { config } from './config';
import logger from './lib/logger';
import { htmlSecurityHeadersMiddleware } from './lib/html-security-headers';
import { errBody, internalErrorBody } from './lib/openapi-schemas';
import { captureRequestException } from './lib/error-tracking/reporter';
import { CONTRACT_SECURITY_SCHEMES } from './lib/contract-route';
import { OAuth2Error, oauth2ErrorBody } from './lib/oauth2-error';
import { SessionRevokedException, sessionRevokedBody } from './lib/session-liveness';
import { registerZenithMetrics } from './lib/prometheus-metrics';
import { getRequestRoute } from './lib/request-helpers';
import { httpMetricsMiddleware } from './middleware/http-metrics';
import { httpLoggerMiddleware } from './middleware/http-logger';
import { captureRawBody, captureRequestBody } from './lib/raw-body-cache';
import { apiAccessLogMiddleware } from './middleware/api-access-log';
import { ipAccessMiddleware } from './middleware/ip-access';
import { maintenanceMiddleware } from './middleware/maintenance';
import { authRateLimit, captchaRateLimit, pathBoundRateLimit, sensitiveRateLimit } from './middleware/rate-limit';
import { requestTraceMiddleware } from './middleware/request-trace';
import { authMiddleware } from './middleware/auth';
import { createCsrfMiddleware } from './middleware/csrf';
import { guard } from './middleware/guard';
import type { RouteDomain } from './routes/_kit';
import { licenseFeatureGate } from './lib/licensing';
import { createOpenApiDocCache, type OpenApiDocCache } from './lib/openapi-doc-cache';

declare module 'hono' {
  interface ContextVariableMap {
    /** pino-http 注入的请求级子 logger（绑定 reqId）；测试 app.request() 场景下不存在 */
    logger?: Logger;
  }
}

export function createAppWithDomains(routeDomains: readonly RouteDomain[], docCache: OpenApiDocCache = createOpenApiDocCache()) {
  const app = new OpenAPIHono();
  const promRegistry = new Registry();
  // @hono/prometheus 1.0 still reads the route from the request property removed in Hono 5.
  const routeLabel = { customLabels: { route: getRequestRoute } };
  const { printMetrics, registerMetrics } = prometheus({
    collectDefaultMetrics: true,
    registry: promRegistry,
    metricOptions: { requestDuration: routeLabel, requestsTotal: routeLabel },
  });
  // 业务/系统指标（CPU/内存/HTTP/WS/DB/Redis 等）注册到同一 Registry，由 GET /metrics 统一输出
  registerZenithMetrics(promRegistry);

  app.use('*', registerMetrics);
  // 监控页指标采集（自带的轻量收集器，独立于 Prometheus）
  app.use('*', httpMetricsMiddleware);
  if (config.otel.enabled) {
    app.use(
      '*',
      httpInstrumentationMiddleware({
        serviceName: config.otel.serviceName,
        serviceVersion: config.otel.serviceVersion,
        captureRequestHeaders: ['x-request-id', 'user-agent'],
        captureResponseHeaders: ['x-request-id'],
      }),
    );
  }
  app.use('*', requestId());
  // AsyncLocalStorage 上下文（允许 currentUser()/getCtx() 在辅助函数中零参取值）
  app.use('*', contextStorage());
  // 链路关联 correlationId：贯穿请求触发的工作流作业/事件 fan-out（跨异步/跨实例）
  app.use('*', requestTraceMiddleware);
  // 全量 API 请求访问事实（与业务操作审计 operation_logs 分离）；采集器异步批量落库。
  app.use('/api/*', apiAccessLogMiddleware);
  app.use('*', secureHeaders({
    crossOriginResourcePolicy: 'cross-origin', // API 允许跨域访问
    crossOriginOpenerPolicy: false,             // 纯 API 服务，不适用
    // CMS 前台 SSR、短链 / 退订 / 表单提示页等 HTML 由本进程直出：默认禁止跨站嵌入（点击劫持）
    xFrameOptions: 'SAMEORIGIN',
  }));
  // Client Hints 选择：Chromium 后续请求携带 Sec-CH-UA-Platform-Version，
  // 供 UA 解析区分 Win10 / Win11（UA 本身在 Win11 上冻结为 NT 10.0）。
  // 不支持的浏览器（Firefox / Safari）直接忽略，无副作用。
  app.use('*', async (c, next) => {
    c.header('Accept-CH', 'Sec-CH-UA-Platform-Version');
    await next();
  });
  // 流式/二进制路由排除压缩：SSE 实时推送 + 文件下载不能被缓冲压缩
  const COMPRESS_EXCLUDE_PREFIXES = ['/api/ws', '/api/files', '/api/db-admin', '/api/log-files', '/api/log-viewer', '/api/monitor/stream', '/api/ai/conversations', '/api/ai/arena', '/api/ai/generations', '/api/public/app-releases'];
  app.use('*', except(
    (c) => COMPRESS_EXCLUDE_PREFIXES.some((p) => c.req.path.startsWith(p)),
    compress(),
  ));
  // 直出 HTML 的 CSP（按响应内联脚本哈希放行）与帧保护，见 lib/html-security-headers.ts。
  // 必须注册在 compress 之后（链路上位于其内侧），这样读到的是压缩前的正文，输出再交给 compress 压缩。
  app.use('*', htmlSecurityHeadersMiddleware);
  // allowMethods 使用 hono 官方默认值（含 PATCH/QUERY），避免显式列表遗漏导致跨域预检失败；
  // allowHeaders 留空 = 反射预检请求头（hono 默认），兼容携带自定义头的客户端。
  // Mastra Studio 的请求带 credentials:'include'，通配符 '*' 对凭据模式无效
  // → /api/mastra 单独反射请求 Origin 并允许凭据（该域鉴权走 Bearer + 权限,不依赖 Cookie）
  app.use('/api/mastra/*', cors({ origin: (origin) => origin, credentials: true, exposeHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'X-Zenith-Error'] }));
  app.use('*', except(
    (c) => c.req.path.startsWith('/api/mastra'),
    cors({ origin: config.corsOrigin, exposeHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'X-Zenith-Error'] }),
  ));
  app.use('*', createCsrfMiddleware({ allowedOrigins: config.allowedOrigins }));
  // ─── 访问日志（pino-http，官方 Hono 集成方式）────────────────────────────────
  // 桥接到 @hono/node-server 暴露的裸 req/res；测试中 app.request() 无 Node socket，
  // c.env.incoming 不存在时跳过（访问日志本就属于服务器运行时）。
  // 基础设施路径不记访问日志；5xx 记 error（计入 logErrorPerMin），其余 info。
  const ACCESS_LOG_IGNORE_PREFIXES = ['/api/health', '/api/metrics', '/api/ws'];
  const accessLog: HttpLogger = pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => ACCESS_LOG_IGNORE_PREFIXES.some((p) => (req.url ?? '').startsWith(p)),
    },
    customLogLevel: (_req, res) => (res.statusCode >= 500 ? 'error' : 'info'),
    customSuccessMessage: (req, res, responseTime) =>
      `${req.method} ${req.url} ${res.statusCode} ${responseTime}ms`,
    customErrorMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
    // 精简序列化：访问行只留 correlationId（quietReqLogger 绑定）+ 方法/路径/状态码/耗时，
    // 不倾倒 req/res 对象与 headers（敏感且冗长）
    serializers: {
      req: () => undefined,
      res: () => undefined,
    },
    customAttributeKeys: { reqId: 'correlationId' },
    quietReqLogger: true,
  });
  app.use('*', async (c, next) => {
    const env = c.env as { incoming?: IncomingMessage & { id?: string }; outgoing?: ServerResponse } | undefined;
    if (env?.incoming && env.outgoing) {
      env.incoming.id = c.get('requestId'); // 复用 hono requestId 作为访问日志关联 ID
      accessLog(env.incoming, env.outgoing);
      c.set('logger', env.incoming.log);    // 请求级子 logger，handler 内 c.get('logger') 可用
    }
    await next();
  });
  // 原文缓存和详细日志读取请求体之前先执行全局大小限制。
  // config.requestBodyLimit === 0 时不挂载，使用运行时默认
  if (config.requestBodyLimit > 0) {
    app.use(
      '*',
      bodyLimit({
        maxSize: config.requestBodyLimit,
        onError: (c) => c.json(errBody('请求体超出大小限制', 413), 413),
      }),
    );
  }
  app.use('/api/public/workflow/*', captureRawBody);
  app.use('/api/public/payment/notify/*', captureRawBody);
  const captureOpenBody = captureRequestBody(config.requestBodyLimit || Infinity);
  app.use('/api/open/v1/*', (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || !c.req.header(OPEN_SIGNATURE_HEADERS.appKey)) return next();
    return captureOpenBody(c, next);
  });
  app.use('*', httpLoggerMiddleware);
  if (config.serverTimingEnabled) {
    app.use('*', timing());
  }

  // ─── 请求超时（仅对 /api/* 生效，排除长耗时路由）───────────────────────────
  // config.requestTimeoutMs === 0 时不挂载
  if (config.requestTimeoutMs > 0) {
    const timeoutMs = config.requestTimeoutMs;
    // 天生长耗时的路径前缀：WebSocket、文件上传/下载、数据库管理（含备份）、客户端制品分发
    const TIMEOUT_EXCLUDE_PREFIXES = ['/api/ws', '/api/files', '/api/db-admin', '/api/log-files', '/api/log-viewer', '/api/monitor/stream', '/api/ai/conversations', '/api/ai/arena', '/api/ai/generations', '/api/public/app-releases', '/api/app-releases'];

    const timeoutMiddleware = timeout(
      timeoutMs,
      () =>
        new HTTPException(408, {
          message: `请求处理超时（${timeoutMs}ms）`,
        }),
    );

    // 使用 hono/combine except() 排除无法设超时的长耗时路由
    app.use(
      '/api/*',
      except(
        (c) => {
          const path = c.req.path;
          return TIMEOUT_EXCLUDE_PREFIXES.some((p) => path.startsWith(p)) || path.endsWith('/export');
        },
        timeoutMiddleware,
      ),
    );
  }

  app.use('/api/*', ipAccessMiddleware);

  // ─── 接口级限流（防暴力破解 / 滥用）────────────────────────────────────────
  app.use('/api/auth/login', authRateLimit);
  app.use('/api/auth/captcha', captchaRateLimit);
  app.use('/api/auth/register', sensitiveRateLimit);
  app.use('/api/auth/forgot-password', sensitiveRateLimit);
  app.use('/api/auth/reset-password', sensitiveRateLimit);

  // 路径绑定限流：匹配自定义规则的 pathPatterns
  app.use('/api/*', pathBoundRateLimit);

  // ─── 维护模式拦截（认证路由、公开维护接口之后注册）────────────────────────
  app.use('/api/*', maintenanceMiddleware);

  // ─── 路由装配（按域，顺序见 src/routes/index.ts）─────────────────────────
  for (const domain of routeDomains) {
    for (const [path, router, options] of domain.mounts()) {
      // 声明了 feature 的挂载整体套 License 门控（off 模式零开销直通）
      if (options?.feature) app.use(`${path}/*`, licenseFeatureGate(options.feature));
      app.route(path, router);
    }
  }

  // ─── Mastra 标准 API(Studio 后端):系统鉴权 + 权限门控后转发到懒加载子 app ──
  // 开发可经 MASTRA_STUDIO_ALLOW_ANONYMOUS=true 免鉴权(Studio 无需贴 token);生产强制鉴权
  if (config.ai.mastraStudioAllowAnonymous) {
    logger.warn('[mastra] /api/mastra 鉴权已放开(MASTRA_STUDIO_ALLOW_ANONYMOUS=true,仅开发环境生效)');
  } else {
    app.use('/api/mastra/*', authMiddleware, guard({ permission: 'ai:studio:access' }));
  }
  app.all('/api/mastra/*', async (c) => {
    const { mastraApiProxy } = await import('./lib/mastra/server');
    return mastraApiProxy(c.req.raw);
  });

  app.get('/metrics', printMetrics);

  // API 文档（无需认证）
  app.openAPIRegistry.registerComponent('securitySchemes', 'BearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: '登录后获取的 accessToken，格式：`Bearer <token>`',
  });
  for (const [name, scheme] of Object.entries(CONTRACT_SECURITY_SCHEMES)) {
    app.openAPIRegistry.registerComponent('securitySchemes', name, scheme);
  }
  const openApiDocConfig = {
    openapi: '3.1.0',
    info: {
      title: 'Zenith Admin API',
      version: process.env.npm_package_version || '0.7.0',
      description:
        'Zenith Admin 后台管理系统 REST API 文档。\n\n' +
        '认证方式：Bearer Token（在 Authorize 中填入登录返回的 `accessToken`）。\n\n' +
        '所有接口的成功响应格式为 `{ code: 0, message: "success", data: T }`，' +
        '失败时 `code` 为非零值。',
    },
    servers: [{ url: '/', description: '当前服务器' }],
    // 全局默认安全方案，公开接口通过 security: [] 单独覆盖
    security: [{ BearerAuth: [] }],
  };
  // 文档生成是 ~10s 的同步 CPU 工作（产物 ~4.5MB），禁止每请求重建（会卡死事件循环）。
  // 生成一次后进程内缓存（含 gzip 预压缩字节）；预热由 bootstrap/openapi-warmup.ts
  // 在 worker 线程完成，预热完成前的首个请求走懒生成兜底。
  const buildOpenApiDocJson = () => JSON.stringify(app.getOpenAPI31Document(openApiDocConfig));
  app.get('/api/openapi.json', (c) => {
    let doc = docCache.get();
    if (!doc) {
      docCache.set(buildOpenApiDocJson());
      doc = docCache.get() as NonNullable<typeof doc>;
    }
    // 直接吐预压缩字节，跳过压缩中间件对 4.5MB 的每请求 gzip
    if (c.req.header('accept-encoding')?.includes('gzip')) {
      return c.body(doc.gzip.slice().buffer as ArrayBuffer, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
      });
    }
    return c.body(doc.json, 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });
  app.get('/api/docs', swaggerUI({ url: '/api/openapi.json' }));

  // ─── 兜底挂载：必须晚于全部 API 路由与文档路由 ───────────────────────────
  // （CMS 前台 SSR 挂在 '/'，按 Host 匹配站点，会吞掉未匹配的一切路径）
  for (const domain of routeDomains) {
    for (const [path, router] of domain.fallback?.() ?? []) app.route(path, router);
  }

  app.notFound((c) => c.json(errBody('接口不存在', 404), 404));

  // 全局未捕获异常处理—统一返回标准错误格式；≥500 进异常日志（含脱敏请求快照），响应体回传 correlationId 便于凭号定位
  app.onError((err, c) => {
    // OAuth2 协议端点必须返回 RFC 6749 格式，标准客户端库才能正确解析错误语义
    if (err instanceof OAuth2Error) {
      return c.json(oauth2ErrorBody(err), err.status);
    }
    if (err instanceof HTTPException) {
      if (err.status >= 500) void captureRequestException(err, c, { status: err.status });
      // 会话已吊销：文案之外附带机读原因，登录页据此展示「已在其他设备登录」等精确提示
      if (err instanceof SessionRevokedException) return c.json(sessionRevokedBody(err.reason), 401);
      return c.json(errBody(err.message || STATUS_CODES[err.status] || '请求失败', err.status), err.status);
    }
    void captureRequestException(err, c, { status: 500 });
    logger.error('[Unhandled Error]', err);
    return c.json(internalErrorBody(c.get('requestId')), 500);
  });

  return { app, buildOpenApiDocJson };
}

