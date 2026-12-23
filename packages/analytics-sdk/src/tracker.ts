/**
 * 前端埋点 SDK（对标 PostHog / 神策）：
 * - 自动采集（页面、点击 autocapture）、自定义事件、属性袋
 * - 环境/来源上下文（UTM/referrer/screen/lang）、匿名→登录身份合并
 * - Web Vitals 性能采集、API 请求监控、离线缓存重试
 * - 远程配置（开关/采样/黑名单/DNT）
 */
import { onCLS, onINP, onLCP, onFCP, onTTFB, type Metric } from 'web-vitals';
import {
  ANALYTICS_CONFIG_VERSION_KEY,
  ANALYTICS_EXPERIMENT_EXPOSURE_EVENT,
  ANALYTICS_RAGE_CLICK_EVENT,
  allowsAnalyticsCollection,
  allowsAnalyticsEvent,
  redactAnalyticsText,
  stripAnalyticsUrl,
} from '@zenith/shared/analytics';
import { TOKEN_KEY, randomUUID } from '@zenith/shared/core';
import type {
  TrackEventInput,
  AnalyticsPublicConfig,
  AnalyticsExperimentAssignment,
  AnalyticsIngestReceipt,
  UserBehaviorEventType,
} from '@zenith/shared/analytics';
import { addBreadcrumb } from './breadcrumbs';
import { configureErrorReporting, configureErrorReporterRuntime, reportError } from './error-reporter';
import { analyticsRequestHeaders } from './http';
import { applyReplayConfig, configureReplayRuntime, notifyReplayTrigger, stopReplay } from './replay';
import { analyticsStorageKey } from './runtime-config';
import type { AnalyticsRuntimeBaseConfig } from './runtime-config';

const FLUSH_INTERVAL_MS = 15_000;
const MAX_BUFFER_SIZE = 50;
const PRE_BUFFER_MAX = 100;
const UNLOAD_CHUNK_SIZE = 20; // 卸载兜底分片大小，规避 sendBeacon/keepalive 64KB body 上限
const SLOW_API_MS = 2000;
const SESSION_KEY = 'zenith_tracker_sid';
const SESSION_TS_KEY = 'zenith_tracker_sid_ts';
const SAMPLED_KEY = 'zenith_tracker_sampled';
const ANON_KEY = 'zenith_anon_id';
const QUEUE_KEY = 'zenith_tracker_queue';
const EXP_ASSIGNMENTS_KEY = 'zenith_tracker_exp_assignments';
const EXPOSURE_SESSION_KEY = 'zenith_tracker_exp_exposure';
const EXP_ASSIGNMENTS_TTL_MS = 30_000;
const DEFAULT_SESSION_IDLE_MINUTES = 30;
const WHITE_SCREEN_CHECK_DELAY_MS = 6000;
const RAGE_CLICK_WINDOW_MS = 2000;
const RAGE_CLICK_THRESHOLD = 3;
// 设置热更新：60s 兜底轮询 + 同浏览器其它标签的 storage 事件即时触发（key 见 shared constants）
const CONFIG_RELOAD_INTERVAL_MS = 60_000;
const OFFLINE_TTL_MS = 24 * 60 * 60_000;

// ─── 滚动深度（页面级最大滚动百分比，usePageTracker 在 page_leave 时读取）─────
let maxScrollDepth = 0;
let scrollTicking = false;

function measureScrollDepth(): void {
  try {
    const doc = document.documentElement;
    const scrollable = doc.scrollHeight - doc.clientHeight;
    const depth =
      scrollable <= 0 ? 100 : Math.min(100, Math.round(((doc.scrollTop + doc.clientHeight) / doc.scrollHeight) * 100));
    if (depth > maxScrollDepth) maxScrollDepth = depth;
  } catch {
    /* ignore */
  }
}

/** 当前页面的最大滚动深度（0-100）。 */
export function getMaxScrollDepth(): number {
  return maxScrollDepth;
}

/** 路由切换时重置滚动深度统计。 */
export function resetScrollDepth(): void {
  maxScrollDepth = 0;
  measureScrollDepth();
}

const DEFAULT_CONFIG: AnalyticsPublicConfig = {
  enabled: true,
  sampleRate: 1,
  trackPageviews: true,
  trackClicks: true,
  trackPerformance: true,
  trackErrors: true,
  trackApi: true,
  maskInputs: true,
  respectDnt: false,
  blacklistPaths: [],
  sessionTimeoutMinutes: DEFAULT_SESSION_IDLE_MINUTES,
  trackReplay: false,
  replaySessionSampleRate: 0,
  replayOnError: true,
  replayMaskAllText: true,
  replayBlockSelector: '',
};

type PendingEvent = Omit<TrackEventInput, 'sessionId' | 'anonymousId' | 'distinctId'>;

// ─── 运行时参数化（多端 SDK 接入：后台 admin / 会员 member 共用同一份 tracker）───
export interface TrackerRuntimeConfig extends AnalyticsRuntimeBaseConfig {
  sdkVersion: string;
  /** 白屏检测根节点选择器 */
  rootSelector: string;
}

let runtime: TrackerRuntimeConfig = {
  apiBase: '/api',
  tokenKey: TOKEN_KEY,
  source: 'web_admin',
  appId: 'admin',
  deploymentId: 'default',
  environment: 'development',
  sdkVersion: '0.0.0',
  rootSelector: '#root',
  consentProvider: () => true,
  siteKey: undefined,
};

function runtimeStorageKey(baseKey: string): string {
  return analyticsStorageKey(runtime.deploymentId, baseKey, runtime.appId);
}

/**
 * 配置 tracker 运行时参数，需在 initTracker() 之前调用。
 * 未显式传入的字段沿用默认值（保持后台现状不变）。
 * 同时把 tokenKey/source/appId/environment/consentProvider 同步给 error-reporter，
 * 避免两个 SDK 的身份/平台字段配置漂移（单向同步：tracker → error-reporter，不产生循环依赖）。
 */
export function configureTracker(next: Partial<TrackerRuntimeConfig>): void {
  const shouldClearExperiments =
    (next.appId !== undefined && next.appId !== runtime.appId) ||
    (next.siteKey !== undefined && next.siteKey !== runtime.siteKey) ||
    (next.tokenKey !== undefined && next.tokenKey !== runtime.tokenKey);
  runtime = { ...runtime, ...next };
  if (shouldClearExperiments) tracker.clearExperimentCache();
  configureErrorReporterRuntime({
    apiBase: runtime.apiBase,
    tokenKey: runtime.tokenKey,
    source: runtime.source,
    appId: runtime.appId,
    deploymentId: runtime.deploymentId,
    environment: runtime.environment,
    sdkVersion: runtime.sdkVersion,
    consentProvider: runtime.consentProvider,
    siteKey: runtime.siteKey,
  });
  configureReplayRuntime({
    apiBase: runtime.apiBase,
    tokenKey: runtime.tokenKey,
    source: runtime.source,
    appId: runtime.appId,
    deploymentId: runtime.deploymentId,
    environment: runtime.environment,
    sdkVersion: runtime.sdkVersion,
    consentProvider: runtime.consentProvider,
    siteKey: runtime.siteKey,
  });
}

function analyticsHeaders(token: string | null, includeJson = true): Record<string, string> {
  return analyticsRequestHeaders({ token, siteKey: runtime.siteKey, includeJson });
}

function parseUtm(): Partial<TrackEventInput> {
  try {
    const p = new URLSearchParams(globalThis.location.search);
    const out: Partial<TrackEventInput> = {};
    if (p.get('utm_source')) out.utmSource = p.get('utm_source')!;
    if (p.get('utm_medium')) out.utmMedium = p.get('utm_medium')!;
    if (p.get('utm_campaign')) out.utmCampaign = p.get('utm_campaign')!;
    if (p.get('utm_term')) out.utmTerm = p.get('utm_term')!;
    if (p.get('utm_content')) out.utmContent = p.get('utm_content')!;
    return out;
  } catch {
    return {};
  }
}

class Tracker {
  private buffer: TrackEventInput[] = [];
  private preBuffer: PendingEvent[] = [];
  private config: AnalyticsPublicConfig = DEFAULT_CONFIG;
  private configLoaded = false;
  private distinctId: string | null = null;
  private anonymousFallback: string | null = null;
  private username: string | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private queueFlushInFlight = false;
  private retryAt = 0;
  private identityGeneration = 0;
  private configRequestId = 0;
  private initialized = false;
  private configReloadTimer: ReturnType<typeof setInterval> | null = null;
  private readonly utm = parseUtm();
  private readonly referrer = (() => {
    try {
      return stripAnalyticsUrl(document.referrer) || undefined;
    } catch {
      return undefined;
    }
  })();
  private assignmentsCache: { fetchedAt: number; data: AnalyticsExperimentAssignment[] } | null = null;

  // ─── 身份 / 会话 ──────────────────────────────────────────────────────────
  private getAnonymousId(): string {
    try {
      const anonymousKey = runtimeStorageKey(ANON_KEY);
      let id = localStorage.getItem(anonymousKey);
      if (!id) {
        id = randomUUID();
        localStorage.setItem(anonymousKey, id);
      }
      return id;
    } catch {
      return (this.anonymousFallback ??= randomUUID());
    }
  }

  private readActiveSessionId(): string | null {
    try {
      const ts = Number(sessionStorage.getItem(runtimeStorageKey(SESSION_TS_KEY)) || 0);
      return Date.now() - ts <= this.config.sessionTimeoutMinutes * 60_000
        ? sessionStorage.getItem(runtimeStorageKey(SESSION_KEY))
        : null;
    } catch {
      return null;
    }
  }

  private getSessionId(): string {
    try {
      const active = this.readActiveSessionId();
      const id = active ?? randomUUID();
      sessionStorage.setItem(runtimeStorageKey(SESSION_TS_KEY), String(Date.now()));
      if (!active) {
        sessionStorage.setItem(runtimeStorageKey(SESSION_KEY), id);
        sessionStorage.removeItem(runtimeStorageKey(SAMPLED_KEY));
        applyReplayConfig(this.config, id);
      }
      return id;
    } catch {
      return randomUUID();
    }
  }

  private isSampled(): boolean {
    try {
      const sampledKey = runtimeStorageKey(SAMPLED_KEY);
      const cached = sessionStorage.getItem(sampledKey);
      if (cached != null) return cached === '1';
      const sampled = Math.random() < this.config.sampleRate;
      sessionStorage.setItem(sampledKey, sampled ? '1' : '0');
      return sampled;
    } catch {
      return true;
    }
  }

  private identifyWithPrefix(prefix: 'u' | 'm', id: number | string, displayName?: string): void {
    const next = `${prefix}:${id}`;
    if (this.distinctId === next) {
      if (displayName) this.username = displayName;
      return;
    }
    if (this.distinctId !== null) this.discardPendingIdentityData();
    else {
      this.identityGeneration += 1;
      this.clearExperimentCache();
    }
    this.distinctId = next;
    if (displayName) this.username = displayName;
    this.track({ eventType: 'identify', eventName: '$identify', pagePath: globalThis.location.pathname });
    if (this.initialized) void this.loadConfig();
  }

  identify(userId: number | string, username?: string): void {
    this.identifyWithPrefix('u', userId, username);
  }

  identifyMember(memberId: number | string, displayName?: string): void {
    this.identifyWithPrefix('m', memberId, displayName);
  }

  reset(): void {
    if (this.distinctId === null) return;
    this.discardPendingIdentityData();
    this.distinctId = null;
    this.username = null;
    if (this.initialized) void this.loadConfig();
  }

  prepareLogout(): void {
    const token = localStorage.getItem(runtime.tokenKey);
    this.flush(token, false);
    this.flushQueueSnapshot(token);
    this.discardPendingIdentityData();
    void stopReplay();
  }

  clearExperimentCache(): void {
    this.assignmentsCache = null;
    try {
      localStorage.removeItem(runtimeStorageKey(EXP_ASSIGNMENTS_KEY));
      sessionStorage.removeItem(runtimeStorageKey(EXPOSURE_SESSION_KEY));
    } catch {
      /* storage unavailable */
    }
  }

  private readExposureSet(): Set<string> {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(runtimeStorageKey(EXPOSURE_SESSION_KEY)) || '[]') as string[]);
    } catch {
      return new Set();
    }
  }

  private writeExposureSet(set: Set<string>): void {
    try {
      sessionStorage.setItem(runtimeStorageKey(EXPOSURE_SESSION_KEY), JSON.stringify([...set].slice(-200)));
    } catch {
      /* ignore */
    }
  }

  async fetchExperimentAssignments(): Promise<AnalyticsExperimentAssignment[]> {
    if (!runtime.consentProvider()) return [];
    const now = Date.now();
    const generation = this.identityGeneration;
    if (this.assignmentsCache && now - this.assignmentsCache.fetchedAt < EXP_ASSIGNMENTS_TTL_MS)
      return this.assignmentsCache.data;
    const cacheKey = runtimeStorageKey(EXP_ASSIGNMENTS_KEY);
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null') as {
        fetchedAt: number;
        data: AnalyticsExperimentAssignment[];
      } | null;
      if (cached && now - cached.fetchedAt < EXP_ASSIGNMENTS_TTL_MS) {
        this.assignmentsCache = cached;
        return cached.data;
      }
    } catch {
      /* ignore */
    }
    try {
      const token = localStorage.getItem(runtime.tokenKey);
      const anonymousId = token ? null : this.getAnonymousId();
      const query = anonymousId ? `?distinctId=${encodeURIComponent(anonymousId)}` : '';
      const res = await fetch(`${runtime.apiBase}/analytics/experiments/assignments${query}`, {
        headers: analyticsHeaders(token, false),
      });
      const json = (await res.json()) as { code: number; data?: AnalyticsExperimentAssignment[] };
      if (generation !== this.identityGeneration || !res.ok || json.code !== 0 || !Array.isArray(json.data)) return [];
      const data = json.data.filter((item) => Number.isInteger(item.experimentId));
      const entry = { fetchedAt: now, data };
      this.assignmentsCache = entry;
      try {
        localStorage.setItem(cacheKey, JSON.stringify(entry));
      } catch {
        /* ignore */
      }
      return data;
    } catch {
      return [];
    }
  }

  async getVariant(expKey: string): Promise<string | null> {
    const assignments = await this.fetchExperimentAssignments();
    const assignment = assignments.find((item) => item.expKey === expKey);
    if (!assignment) return null;
    const exposureKey = `${assignment.experimentId}:${assignment.variantKey}:${this.getSessionId()}`;
    const exposed = this.readExposureSet();
    if (!exposed.has(exposureKey)) {
      exposed.add(exposureKey);
      this.writeExposureSet(exposed);
      this.track({
        eventType: 'custom',
        eventName: ANALYTICS_EXPERIMENT_EXPOSURE_EVENT,
        pagePath: globalThis.location?.pathname || '/',
        properties: {
          experimentId: assignment.experimentId,
          expKey: assignment.expKey,
          variantKey: assignment.variantKey,
        },
      });
    }
    return assignment.variantKey;
  }

  private discardPendingIdentityData(): void {
    this.clearExperimentCache();
    this.discardPendingDelivery();
    this.anonymousFallback = null;
    try {
      sessionStorage.removeItem(runtimeStorageKey(SESSION_KEY));
      sessionStorage.removeItem(runtimeStorageKey(SESSION_TS_KEY));
      sessionStorage.removeItem(runtimeStorageKey(SAMPLED_KEY));
      localStorage.removeItem(runtimeStorageKey(ANON_KEY));
    } catch {
      /* storage unavailable */
    }
  }

  private discardPendingDelivery(): void {
    this.identityGeneration += 1;
    this.buffer = [];
    this.preBuffer = [];
    try {
      localStorage.removeItem(runtimeStorageKey(QUEUE_KEY));
    } catch {
      /* storage unavailable */
    }
  }

  // ─── 初始化 ───────────────────────────────────────────────────────────────
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.setupAutocapture();
    this.setupWebVitals();
    this.setupApiMonitor();
    void this.loadConfig();
    this.flushTimer = setInterval(() => {
      this.flush();
      this.flushQueue();
    }, FLUSH_INTERVAL_MS);
    this.setupUnloadFlush();
    this.setupScrollDepth();
    this.setupWhiteScreenCheck();
    this.setupConfigHotReload();
    this.flushQueue();
  }

  /** 采集设置热更新：60s 兜底轮询 + 同浏览器其它标签写入版本号后 storage 事件即时重拉。 */
  private setupConfigHotReload(): void {
    if (this.configReloadTimer) return; // 已注册（init 已由 initialized 保护，双重防御避免重复计时器/监听）
    this.configReloadTimer = setInterval(() => {
      void this.loadConfig();
    }, CONFIG_RELOAD_INTERVAL_MS);
    try {
      globalThis.addEventListener?.('storage', (e: StorageEvent) => {
        if (e.key === runtimeStorageKey(ANALYTICS_CONFIG_VERSION_KEY)) void this.loadConfig();
      });
    } catch {
      /* 非浏览器环境（SSR/测试）忽略 */
    }
  }

  private applyConfig(config: AnalyticsPublicConfig): void {
    this.config = config;
    if (!this.isEnabled() || !runtime.consentProvider()) this.discardPendingDelivery();
    configureErrorReporting({
      enabled: this.config.enabled,
      trackErrors: this.config.trackErrors,
      respectDnt: this.config.respectDnt,
      blacklistPaths: this.config.blacklistPaths,
    });
    // 会话回放跟随远程配置启停（rrweb 惰性加载，关闭时零开销）
    applyReplayConfig(this.config, this.readActiveSessionId());
    this.configLoaded = true;
    this.drainPreBuffer();
  }

  /** 供设置页保存成功后手动触发当前标签页立即重拉配置（不下发配置内容，仅重新拉取）。 */
  reloadConfig(): void {
    void this.loadConfig();
  }

  /** 供宿主应用的实时通道直接下发远程配置。 */
  updateConfig(config: AnalyticsPublicConfig): void {
    this.applyConfig(config);
  }

  private setupScrollDepth(): void {
    document.addEventListener(
      'scroll',
      () => {
        if (scrollTicking) return;
        scrollTicking = true;
        requestAnimationFrame(() => {
          measureScrollDepth();
          scrollTicking = false;
        });
      },
      { capture: true, passive: true },
    );
  }

  /** 白屏检测：应用启动数秒后根节点仍无可见内容则上报。 */
  private setupWhiteScreenCheck(): void {
    setTimeout(() => {
      try {
        if (!this.config.trackErrors) return;
        const root = document.querySelector(runtime.rootSelector);
        const hasContent = !!root && (root.children.length > 0 || (root.textContent ?? '').trim().length > 0);
        if (!hasContent) {
          reportError('white_screen', '检测到疑似白屏：根节点无渲染内容', {
            level: 'fatal',
            context: { readyState: document.readyState, path: globalThis.location.pathname },
          });
        }
      } catch {
        /* ignore */
      }
    }, WHITE_SCREEN_CHECK_DELAY_MS);
  }

  private async loadConfig(): Promise<void> {
    const requestId = ++this.configRequestId;
    try {
      const token = localStorage.getItem(runtime.tokenKey);
      const res = await fetch(`${runtime.apiBase}/analytics/config`, {
        headers: analyticsHeaders(token, false),
      });
      const json = (await res.json()) as { code: number; data: AnalyticsPublicConfig };
      if (requestId === this.configRequestId && res.ok && json.code === 0 && json.data) {
        this.applyConfig(json.data);
      }
    } catch {
      /* 保留已确认的上一次配置，首屏继续等待 */
    }
  }

  /** 配置就绪后按最终配置重放 pre-buffer 事件（disabled/未采样则丢弃）。 */
  private drainPreBuffer(): void {
    const pending = this.preBuffer.splice(0);
    for (const e of pending) this.doTrack(e);
  }

  private isEnabled(): boolean {
    return allowsAnalyticsCollection(
      this.config,
      navigator.doNotTrack === '1' || (globalThis as { doNotTrack?: string }).doNotTrack === '1',
    );
  }

  // ─── 核心 track ───────────────────────────────────────────────────────────
  track(event: PendingEvent): void {
    // 远程配置返回前暂存，就绪后按最终配置过滤重放，避免首屏事件绕过开关/采样
    if (!this.configLoaded) {
      if (this.preBuffer.length < PRE_BUFFER_MAX) this.preBuffer.push({ ...event, ts: event.ts ?? Date.now() });
      return;
    }
    this.doTrack(event);
  }

  private doTrack(event: PendingEvent): void {
    if (!runtime.consentProvider()) return;
    if (!this.isEnabled()) return;
    if (event.eventType === 'page_view') applyReplayConfig(this.config, this.readActiveSessionId());
    if (!allowsAnalyticsEvent(this.config, event)) return;
    const sessionId = this.getSessionId();
    if (event.eventType !== 'identify' && !this.isSampled()) return;

    const enriched: TrackEventInput = {
      ...event,
      eventId: event.eventId ?? randomUUID(),
      sessionId,
      anonymousId: this.getAnonymousId(),
      distinctId: this.distinctId ?? undefined,
      referrer: event.referrer
        ? stripAnalyticsUrl(event.referrer)
        : event.eventType === 'page_view'
          ? this.referrer
          : undefined,
      // 页面标题：只有 $pageview / $pageleave 显式携带（来自 trackPageView 的页面上下文），
      // autocapture / web_vitals / api 等自动事件只带 pagePath，导致明细里页面列忽有忽无。
      // 统一兜底：同路径用页面上下文的标题，否则退回 document.title（SPA 每路由都会同步）。
      pageTitle:
        event.pageTitle ??
        (currentPage && currentPage.path === event.pagePath && currentPage.title ? currentPage.title : undefined) ??
        (typeof document !== 'undefined' && document.title ? document.title : undefined),
      screenW: event.screenW ?? globalThis.screen?.width,
      screenH: event.screenH ?? globalThis.screen?.height,
      language: event.language ?? navigator.language,
      ts: event.ts ?? Date.now(),
      ...(event.eventType === 'page_view' ? this.utm : {}),
      // 强制覆盖平台字段：调用方（业务代码/离线队列）不可伪造 source/appId/environment/sdkVersion
      source: runtime.source,
      appId: runtime.appId,
      environment: runtime.environment,
      sdkVersion: runtime.sdkVersion,
    };
    this.buffer.push(enriched);
    if (this.buffer.length >= MAX_BUFFER_SIZE) this.flush();
  }

  // ─── 上报 / 重试 ──────────────────────────────────────────────────────────
  private async postBatch(
    events: TrackEventInput[],
    token: string | null,
    keepalive = false,
  ): Promise<TrackEventInput[]> {
    try {
      const response = await fetch(`${runtime.apiBase}/analytics/events`, {
        method: 'POST',
        headers: analyticsHeaders(token),
        body: JSON.stringify({ events }),
        keepalive,
      });
      if (response.ok) {
        const receipt = (await response.json()) as { code?: number; data?: AnalyticsIngestReceipt };
        if (receipt.code === 0 && Array.isArray(receipt.data?.results)) {
          const ack = new Set(
            receipt.data.results
              .filter(
                (item) =>
                  item &&
                  typeof item.eventId === 'string' &&
                  ['accepted', 'duplicate', 'rejected'].includes(item.status),
              )
              .map((item) => item.eventId),
          );
          return events.filter((event) => !event.eventId || !ack.has(event.eventId.toLowerCase()));
        }
      } else if (response.status < 500 && ![408, 425, 429].includes(response.status)) {
        return [];
      }
      const header = response.headers.get('retry-after');
      const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : FLUSH_INTERVAL_MS;
      this.retryAt = Date.now() + Math.min(300_000, Math.max(FLUSH_INTERVAL_MS, delay));
    } catch {
      this.retryAt = Date.now() + FLUSH_INTERVAL_MS;
    }
    return events;
  }

  private canDeliver(): boolean {
    return this.configLoaded && this.isEnabled() && runtime.consentProvider();
  }

  private flush(tokenOverride?: string | null, requeueOnFailure = true): void {
    if (!this.canDeliver() || this.buffer.length === 0) return;
    const events = this.buffer.splice(0);
    const generation = this.identityGeneration;
    const token = tokenOverride === undefined ? localStorage.getItem(runtime.tokenKey) : tokenOverride;
    if (Date.now() < this.retryAt && requeueOnFailure) {
      this.enqueue(events);
      return;
    }
    void this.postBatch(events, token).then((retry) => {
      if (requeueOnFailure && generation === this.identityGeneration && this.canDeliver()) this.enqueue(retry);
    });
  }

  private flushSync(): void {
    if (!this.canDeliver() || this.buffer.length === 0) return;
    const events = this.buffer.splice(0);
    const generation = this.identityGeneration;
    const token = localStorage.getItem(runtime.tokenKey);
    // 分片规避 sendBeacon / keepalive 的 64KB body 上限
    for (let i = 0; i < events.length; i += UNLOAD_CHUNK_SIZE) {
      const chunk = events.slice(i, i + UNLOAD_CHUNK_SIZE);
      this.enqueue(chunk);
      void this.postBatch(chunk, token, true).then((retry) => {
        if (generation !== this.identityGeneration) return;
        const remaining = new Set(retry.map((event) => event.eventId));
        this.removeAcknowledged(chunk.filter((event) => !remaining.has(event.eventId)));
      });
    }
  }

  private enqueue(events: TrackEventInput[]): void {
    if (events.length === 0) return;
    try {
      const queueKey = runtimeStorageKey(QUEUE_KEY);
      const existing = JSON.parse(localStorage.getItem(queueKey) || '[]') as TrackEventInput[];
      const fresh = [...existing, ...events].filter(
        (event) => event.eventId && event.ts && Date.now() - event.ts <= OFFLINE_TTL_MS,
      );
      const merged = [...new Map(fresh.map((event) => [event.eventId, event])).values()].slice(-500);
      localStorage.setItem(queueKey, JSON.stringify(merged));
    } catch {
      /* storage full / unavailable */
    }
  }

  private removeAcknowledged(events: TrackEventInput[]): void {
    if (events.length === 0) return;
    try {
      const key = runtimeStorageKey(QUEUE_KEY);
      const acknowledged = new Set(events.map((event) => event.eventId));
      const queued = JSON.parse(localStorage.getItem(key) || '[]') as TrackEventInput[];
      localStorage.setItem(key, JSON.stringify(queued.filter((event) => !acknowledged.has(event.eventId))));
    } catch {
      /* storage unavailable */
    }
  }

  private flushQueueSnapshot(token: string | null): void {
    if (!this.canDeliver()) return;
    try {
      const queueKey = runtimeStorageKey(QUEUE_KEY);
      const queued = (JSON.parse(localStorage.getItem(queueKey) || '[]') as TrackEventInput[]).filter(
        (event) =>
          event.eventId &&
          event.ts &&
          Date.now() - event.ts <= OFFLINE_TTL_MS &&
          allowsAnalyticsEvent(this.config, event),
      );
      localStorage.removeItem(queueKey);
      if (queued.length === 0) return;
      for (let i = 0; i < queued.length; i += MAX_BUFFER_SIZE) {
        const events = queued.slice(i, i + MAX_BUFFER_SIZE);
        fetch(`${runtime.apiBase}/analytics/events`, {
          method: 'POST',
          headers: analyticsHeaders(token),
          body: JSON.stringify({ events }),
          keepalive: true,
        }).catch(() => {
          /* identity is leaving; never leak this batch into the next account */
        });
      }
    } catch {
      /* ignore */
    }
  }

  private flushQueue(tokenOverride?: string | null, requeueOnFailure = true): void {
    if (this.queueFlushInFlight || !this.canDeliver() || Date.now() < this.retryAt) return;
    this.queueFlushInFlight = true;
    const token = tokenOverride === undefined ? localStorage.getItem(runtime.tokenKey) : tokenOverride;
    const generation = this.identityGeneration;
    void this.drainQueue(token, requeueOnFailure, generation).finally(() => {
      this.queueFlushInFlight = false;
    });
  }

  private async drainQueue(token: string | null, requeueOnFailure: boolean, generation: number): Promise<void> {
    try {
      while (true) {
        if (generation !== this.identityGeneration) return;
        const queueKey = runtimeStorageKey(QUEUE_KEY);
        const queued = JSON.parse(localStorage.getItem(queueKey) || '[]') as TrackEventInput[];
        if (queued.length === 0) return;
        if (!this.canDeliver()) {
          this.discardPendingDelivery();
          return;
        }
        const head = queued.slice(0, MAX_BUFFER_SIZE);
        const events = head.filter(
          (event) =>
            event.eventId &&
            event.ts &&
            Date.now() - event.ts <= OFFLINE_TTL_MS &&
            allowsAnalyticsEvent(this.config, event),
        );
        const retry = events.length > 0 ? await this.postBatch(events, token) : [];
        if (generation !== this.identityGeneration) return;
        const remaining = new Set(retry.map((event) => event.eventId));
        this.removeAcknowledged(requeueOnFailure ? head.filter((event) => !remaining.has(event.eventId)) : head);
        if (retry.length > 0) return;
      }
    } catch {
      /* ignore */
    }
  }

  private setupUnloadFlush(): void {
    // 页面终态兜底：先补发未关闭的 page_leave（整页刷新 / 关标签 / 直达 URL），再冲刷缓冲。
    // pagehide 是标准信号，但部分嵌入式 WebView / 自动化环境只触发 beforeunload，
    // 因此两个都挂（emitPageLeave 幂等：上下文已清时为 no-op，不会重复发事件）
    const finalize = () => {
      flushPageLifecycleForUnload();
      this.flushSync();
    };
    document.addEventListener('pagehide', finalize);
    globalThis.addEventListener('beforeunload', finalize);
    document.addEventListener('visibilitychange', () => {
      const hidden = document.visibilityState === 'hidden';
      onPageVisibilityChange(hidden);
      if (hidden) this.flushSync();
    });
  }

  // ─── 自动采集：点击 ───────────────────────────────────────────────────────
  private rageState: { key: string; count: number; lastTs: number } | null = null;

  /** Rage click 检测：同元素短时间连点，暗示按钮失效或 UI 卡顿。 */
  private detectRageClick(key: string, label: string): void {
    const now = Date.now();
    if (this.rageState?.key === key && now - this.rageState.lastTs < RAGE_CLICK_WINDOW_MS) {
      this.rageState.count += 1;
      this.rageState.lastTs = now;
      if (this.rageState.count === RAGE_CLICK_THRESHOLD) {
        this.track({
          eventType: 'custom',
          eventName: ANALYTICS_RAGE_CLICK_EVENT,
          pagePath: globalThis.location.pathname,
          elementKey: key.slice(0, 128),
          elementLabel: label.slice(0, 128),
          properties: { clicks: RAGE_CLICK_THRESHOLD, windowMs: RAGE_CLICK_WINDOW_MS },
        });
        addBreadcrumb({ type: 'custom', message: `rage click: ${label || key}`, level: 'warning' });
        // 暴躁点击是强挫败信号：触发回放缓冲上传（buffer→streaming）
        notifyReplayTrigger('rage_click', key.slice(0, 128));
      }
    } else {
      this.rageState = { key, count: 1, lastTs: now };
    }
  }

  private setupAutocapture(): void {
    document.addEventListener(
      'click',
      (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        // [role=tab|menuitem|option]：Tabs/菜单/下拉选项等 div 基交互控件（Semi Tabs 的 tab bar 为 div）
        const el = target.closest<HTMLElement>(
          '[data-track],button,a,[role="button"],[role="tab"],[role="menuitem"],[role="option"],input[type="submit"],input[type="button"]',
        );
        if (!el) return;
        const dataKey = el.getAttribute('data-track');
        // data-sensitive 元素（或其后代）不采集任何文本，仅保留 tag / 显式 key
        const sensitive = el.closest('[data-sensitive]') != null;
        const rawLabel = sensitive
          ? ''
          : (
              el.getAttribute('data-track-label') ||
              el.getAttribute('aria-label') ||
              el.textContent ||
              el.getAttribute('title') ||
              ''
            )
              .trim()
              .slice(0, 60);
        const label = this.config.maskInputs ? redactAnalyticsText(rawLabel) : rawLabel;
        const tag = el.tagName.toLowerCase();
        const key = dataKey || (el.id ? `${tag}#${el.id}` : label ? `${tag}:${label.slice(0, 24)}` : tag);
        const area =
          el.closest<HTMLElement>('[data-area]')?.getAttribute('data-area') ||
          el.getAttribute('data-track-area') ||
          undefined;
        // 视口相对坐标（百分比），支撑零配置全页点击热力图。
        // 程序化点击（el.click()）的 clientX/Y 恒为 (0,0)，会把热力图左上角污染成假热区：
        // 此时回退到元素几何中心，保证坐标始终指向真实控件位置。
        const vw = globalThis.innerWidth;
        const vh = globalThis.innerHeight;
        let px = e.clientX;
        let py = e.clientY;
        if (px === 0 && py === 0 && !e.isTrusted) {
          const rect = el.getBoundingClientRect();
          px = rect.left + rect.width / 2;
          py = rect.top + rect.height / 2;
        }
        const clickX = vw > 0 ? Math.max(0, Math.min(100, Math.round((px / vw) * 1000) / 10)) : undefined;
        const clickY = vh > 0 ? Math.max(0, Math.min(100, Math.round((py / vh) * 1000) / 10)) : undefined;
        addBreadcrumb({ type: 'click', message: label || key, data: { tag } });
        this.detectRageClick(key, label || key);
        this.track({
          eventType: 'feature_use',
          eventName: '$autocapture',
          pagePath: globalThis.location.pathname,
          elementKey: key.slice(0, 128),
          elementLabel: label || key,
          componentArea: area ?? undefined,
          clickX,
          clickY,
        });
      },
      { capture: true, passive: true },
    );
  }

  // ─── 自动采集：Web Vitals ─────────────────────────────────────────────────
  private setupWebVitals(): void {
    const handler = (m: Metric) => {
      this.track({
        eventType: 'perf',
        eventName: '$web_vitals',
        pagePath: globalThis.location.pathname,
        metricName: m.name,
        metricValue: Math.round(m.value * 1000) / 1000,
      });
    };
    try {
      onLCP(handler);
      onINP(handler);
      onCLS(handler);
      onFCP(handler);
      onTTFB(handler);
    } catch {
      /* ignore */
    }
  }

  // ─── 自动采集：API 监控 ───────────────────────────────────────────────────
  private setupApiMonitor(): void {
    const isInternal = (url: string, method: string) => {
      if (method !== 'POST') return false;
      try {
        const path = new URL(url, globalThis.location.origin).pathname;
        return path.endsWith('/api/analytics/events') || path.endsWith('/api/frontend-errors');
      } catch {
        return false;
      }
    };

    const record = (
      url: string,
      method: string,
      status: number,
      durationMs: number,
      failed: boolean,
      correlationId?: string | null,
    ) => {
      if (isInternal(url, method)) return;
      addBreadcrumb({
        type: 'http',
        message: `${method} ${url} → ${failed ? 'ERR' : status}`,
        level: status >= 400 || failed ? 'warning' : 'info',
        data: { status, durationMs },
      });
      if (status >= 400 || failed || durationMs > SLOW_API_MS) {
        this.track({
          eventType: 'api_request',
          eventName: '$api',
          pagePath: globalThis.location.pathname,
          durationMs: Math.round(durationMs),
          properties: { url, method, status, failed },
        });
      }
      if ((status >= 500 || failed) && this.config.trackErrors) {
        reportError('http_error', `${method} ${url} ${failed ? '请求失败' : status}`, {
          level: 'error',
          httpStatus: status || undefined,
          httpMethod: method,
          httpUrl: url,
          // 服务端链路 ID：既作一等字段 correlationId（与服务端异常事件互查），也保留 context.correlationId 供链路追踪跳转
          correlationId: correlationId ?? undefined,
          context: correlationId ? { correlationId } : undefined,
        });
      }
    };

    const origFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
      const req = args[0];
      const url = typeof req === 'string' ? req : req instanceof URL ? req.href : (req as Request).url;
      const method = (args[1]?.method || (req instanceof Request ? req.method : 'GET') || 'GET').toUpperCase();
      const start = performance.now();
      try {
        const res = await origFetch(...args);
        // 防御性读取：非标准 Response（测试替身/旧运行时）可能没有 headers
        let correlationId: string | null = null;
        try {
          correlationId = res.headers?.get?.('X-Request-Id') ?? null;
        } catch {
          /* ignore */
        }
        record(url, method, res.status, performance.now() - start, false, correlationId);
        return res;
      } catch (err) {
        record(url, method, 0, performance.now() - start, true);
        throw err;
      }
    };

    const OrigXHR = globalThis.XMLHttpRequest;
    if (OrigXHR) {
      const open = OrigXHR.prototype.open;
      const send = OrigXHR.prototype.send;
      type Tracked = XMLHttpRequest & { __t?: { url: string; method: string; start: number } };
      OrigXHR.prototype.open = function (this: Tracked, method: string, url: string | URL, ...rest: unknown[]) {
        this.__t = { url: String(url), method: (method || 'GET').toUpperCase(), start: 0 };
        // oxlint-disable-next-line typescript/no-explicit-any
        return (open as any).apply(this, [method, url, ...rest]);
      };
      OrigXHR.prototype.send = function (this: Tracked, ...args: unknown[]) {
        if (this.__t) {
          this.__t.start = performance.now();
          this.addEventListener('loadend', () => {
            if (!this.__t) return;
            const failed = this.status === 0;
            record(this.__t.url, this.__t.method, this.status, performance.now() - this.__t.start, failed);
          });
        }
        // oxlint-disable-next-line typescript/no-explicit-any
        return (send as any).apply(this, args);
      };
    }
  }
}

const tracker = new Tracker();

/** 在 App 启动时调用一次，开启自动采集。 */
export function initTracker(): void {
  tracker.init();
}

/**
 * 设置热更新：立即重拉采集配置（远程 /analytics/config），不下发配置内容本身。
 * 供采集设置页保存成功后调用，使当前标签页无需刷新即可生效；跨标签页请配合
 * `localStorage.setItem(ANALYTICS_CONFIG_VERSION_KEY, ...)`（经部署 namespace）触发 storage 事件。
 */
export function reloadTrackerConfig(): void {
  tracker.reloadConfig();
}

/** 由宿主实时通道直接应用远程配置。 */
export function applyRemoteConfig(config: AnalyticsPublicConfig): void {
  tracker.updateConfig(config);
}

/** 使远程配置缓存失效并立即重新拉取。 */
export function invalidateConfigCache(): void {
  tracker.reloadConfig();
}

/** 拉取当前身份的 A/B 实验分流结果（5 分钟本地缓存）。 */
export function fetchExperimentAssignments(): Promise<AnalyticsExperimentAssignment[]> {
  return tracker.fetchExperimentAssignments();
}

/** 获取指定实验变体；命中时自动上报会话内去重的曝光事件。 */
export function getVariant(expKey: string): Promise<string | null> {
  return tracker.getVariant(expKey);
}

/** 关联登录用户身份（匿名 → 登录合并）。 */
export function identify(userId: number | string, username?: string): void {
  tracker.identify(userId, username);
}

/** 关联登录会员身份（会员 SPA 专用，distinctId 前缀为 `m:`，与 admin 的 `u:` 互不相同）。 */
export function identifyMember(memberId: number | string, displayName?: string): void {
  tracker.identifyMember(memberId, displayName);
}

/** 退出登录时重置身份。 */
export function resetIdentity(): void {
  tracker.reset();
}

/** 退出登录前用当前 token 尽力发送旧身份事件，避免后续账号接管队列。 */
export function prepareTrackerLogout(): void {
  tracker.prepareLogout();
}

// ─── 页面停留生命周期（SDK 统一权威）─────────────────────────────────────────
// usePageTracker 只报路由边界；可见时长累计、滚动深度、整页卸载（pagehide）兜底都在这里维护。
// 时长统计不放在 React effect cleanup 里（整页刷新 / 关标签 / 直达 URL 不执行 cleanup，
// 否则所有以 full-reload 结束的访问停留数据全部丢失：页面停留 / 会话时长 / 跳出率系统性失真）。
interface CurrentPageContext {
  path: string;
  title?: string;
  visibleMs: number;
  visibleSince: number | null;
}

let currentPage: CurrentPageContext | null = null;

/** 把「可见中」的进行时段累计进 visibleMs（hidden / 离开时调用）。 */
function accumulatePageVisible(): void {
  if (currentPage && currentPage.visibleSince != null) {
    currentPage.visibleMs += Date.now() - currentPage.visibleSince;
    currentPage.visibleSince = null;
  }
}

/** 恢复可见计时（visibilitychange → visible）。 */
function resumePageVisible(): void {
  if (currentPage && currentPage.visibleSince == null) currentPage.visibleSince = Date.now();
}

/** 关闭当前页面上下文并发出 page_leave（幂等：无上下文时静默）。 */
function emitPageLeave(): void {
  if (!currentPage) return;
  accumulatePageVisible();
  const { path, title, visibleMs } = currentPage;
  currentPage = null;
  tracker.track({
    eventType: 'page_leave',
    eventName: '$pageleave',
    pagePath: path,
    durationMs: Math.max(0, Math.round(visibleMs)),
    pageTitle: title,
    scrollDepth: getMaxScrollDepth(),
  });
}

/** @internal 整页卸载兜底：pagehide 时补发 page_leave（trackPageView 建立的上下文尚未关闭时）。 */
export function flushPageLifecycleForUnload(): void {
  emitPageLeave();
}

/** @internal visibilitychange 联动：hidden 暂停计时，visible 恢复计时。 */
export function onPageVisibilityChange(hidden: boolean): void {
  if (hidden) accumulatePageVisible();
  else resumePageVisible();
}

/** 页面进入：建立停留上下文（上一页未正常关闭时自动补发其 page_leave）。 */
export function trackPageView(pagePath: string, pageTitle?: string): void {
  if (currentPage) emitPageLeave();
  resetScrollDepth();
  currentPage = {
    path: pagePath,
    title: pageTitle,
    visibleMs: 0,
    visibleSince: typeof document !== 'undefined' && document.visibilityState === 'visible' ? Date.now() : null,
  };
  addBreadcrumb({ type: 'navigation', message: pageTitle ? `${pageTitle} (${pagePath})` : pagePath });
  tracker.track({ eventType: 'page_view', eventName: '$pageview', pagePath, pageTitle });
}

/** 页面离开（SPA 路由切换）：时长与滚动深度由 SDK 统一计算。 */
export function trackPageLeave(_pagePath?: string): void {
  emitPageLeave();
}

/** 功能点击（手动埋点）。 */
export function trackFeature(elementKey: string, elementLabel: string, componentArea?: string): void {
  tracker.track({
    eventType: 'feature_use',
    eventName: '$feature',
    pagePath: globalThis.location.pathname,
    elementKey,
    elementLabel,
    componentArea,
  });
}

/** 自定义事件（带属性袋）。 */
export function trackEvent(eventName: string, properties?: Record<string, unknown>): void {
  tracker.track({ eventType: 'custom', eventName, pagePath: globalThis.location.pathname, properties });
}

/** 区域点击采集（用于点击分布图）。 */
export function trackAreaClick(
  e: { clientX: number; clientY: number },
  containerEl: HTMLElement,
  componentArea: string,
): void {
  const rect = containerEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const clickX = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
  const clickY = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
  tracker.track({
    eventType: 'area_click',
    eventName: '$areaclick',
    pagePath: globalThis.location.pathname,
    componentArea,
    clickX: Math.max(0, Math.min(100, clickX)),
    clickY: Math.max(0, Math.min(100, clickY)),
  });
}

export type { UserBehaviorEventType };
