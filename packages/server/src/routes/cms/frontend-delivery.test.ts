import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import type { MemberJwtPayload } from '../../middleware/member-auth';

const state = vi.hoisted(() => ({
  site: { id: 3, code: 'delivery', name: 'Delivery', staticMode: 'static', settings: {} },
  run: vi.fn(),
  blocked: vi.fn(),
  readStatic: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  render: vi.fn(),
  audience: vi.fn(),
  viewer: undefined as MemberJwtPayload | undefined,
  // 与真实 readCmsCacheEpoch 同构：代次:可见性:失效版本，测试可推进以模拟交付快照变化
  cacheEpoch: '17:2:redis-epoch',
}));
vi.mock('../../db', () => ({ db: {} }));
vi.mock('../../config', () => ({ config: { redis: { keyPrefix: 'test:' } } }));
vi.mock('../../lib/redis', () => ({ default: { get: state.redisGet, setex: state.redisSet } }));
vi.mock('../../lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../middleware/optional-member-session', () => ({
  optionalMemberSessionMiddleware: (ctx: Context, next: () => Promise<void>) => {
    if (state.viewer && ctx.req.header('Authorization')) ctx.set('member', state.viewer);
    return next();
  },
}));
vi.mock('../../services/cms/cms-sites.service', () => ({
  resolveSiteByHost: async () => state.site,
  resolveSiteByCode: async () => state.site,
}));
vi.mock('../../services/cms/cms-redirects.service', () => ({ resolveRedirect: async () => null }));
vi.mock('../../services/cms/cms-render.service', () => ({
  renderSitePath: state.render,
  renderSearchPage: state.render,
  renderContentPreviewPage: state.render,
  generateRssXml: vi.fn(),
  findChannelByPath: vi.fn(),
  ensureSiteThemeCssAsset: vi.fn(),
  ensureSiteIslandsAsset: vi.fn(),
}));
vi.mock('../../services/cms/cms-preview.service', () => ({ resolveCmsPreviewRevision: vi.fn() }));
vi.mock('../../services/cms/cms-generation-storage.service', () => ({
  cmsGenerationNeedsDynamicDelivery: state.blocked,
  withCmsPublicGeneration: (_site: number, run: () => Promise<unknown>) => state.run(run),
}));
vi.mock('../../services/cms/cms-static.service', () => ({
  readStaticFile: state.readStatic,
  writeStaticFile: vi.fn(),
  generateSitemapXml: vi.fn(),
  buildRobotsTxt: vi.fn(),
  isCmsStaticArtifactCurrent: async () => true,
  assertCmsHybridWriteSafe: vi.fn(),
}));
vi.mock('../../services/cms/cms-telemetry-context', () => ({
  withCmsTelemetryEnvironment: (_env: string, run: () => unknown) => run(),
}));
vi.mock('../../services/cms/cms-pages.service', () => ({ resolveDynamicCmsPageForPath: state.audience }));
vi.mock('../../services/cms/cms-site-publish-lock.service', () => ({
  assertCmsPublishFence: vi.fn(),
  withCmsStaticWriteFence: vi.fn(),
}));
vi.mock('../../services/cms/cms-cache.service', () => ({ readCmsCacheEpoch: async () => state.cacheEpoch }));
vi.mock('../../lib/request-helpers', () => ({ getClientIp: () => '127.0.0.1' }));

import { createCmsFrontendRoutes } from './frontend';
import {
  cmsDeliverySnapshot,
  withCmsDeliverySnapshot,
  withCmsGenerationContext,
} from '../../services/cms/cms-generation-context';
import { readCmsDeliveryMarkers, stampCmsDeliveryMarkers } from '../../services/cms/cms-delivery-markers';

const html = '<html><head><title>Delivery</title></head><body>fresh content</body></html>';
const captured = { generationId: 17, releaseId: 8, visibilityEpoch: 2, capturedVisibilityEpoch: 2 };
const request = () => createCmsFrontendRoutes().request('http://delivery.example/');

beforeEach(() => {
  vi.clearAllMocks();
  state.site.staticMode = 'static';
  state.run.mockImplementation((run: () => Promise<unknown>) =>
    withCmsGenerationContext({ siteId: 3, ...captured, candidate: false }, run),
  );
  state.blocked.mockResolvedValue(false);
  state.audience.mockResolvedValue(null);
  state.viewer = undefined;
  state.cacheEpoch = '17:2:redis-epoch';
  state.readStatic.mockResolvedValue(null);
  state.redisGet.mockResolvedValue(null);
  state.redisSet.mockResolvedValue('OK');
  state.render.mockImplementation(async () => ({
    status: 200,
    kind: 'home',
    html: stampCmsDeliveryMarkers(html, cmsDeliverySnapshot()),
  }));
});

describe('CMS public HTML delivery snapshot', () => {
  it('serves a verified static body with matching generation, release and epoch headers', async () => {
    const cached = stampCmsDeliveryMarkers(html, captured);
    state.readStatic.mockResolvedValue(cached);
    const response = await request();
    expect(response.headers.get('X-Cms-Cache')).toBe('static');
    expect(response.headers.get('X-Cms-Generation')).toBe('17');
    expect(response.headers.get('X-Cms-Release')).toBe('8');
    expect(response.headers.get('X-Cms-Visibility-Epoch')).toBe('2');
    expect(await response.text()).toBe(cached);
    expect(state.render).not.toHaveBeenCalled();
  });
  it.each(['static', 'dynamic'])('validates %s delivery before returning a conditional 304', async (mode) => {
    state.site.staticMode = mode;
    const cached = stampCmsDeliveryMarkers(html, captured);
    state.readStatic.mockResolvedValue(cached);
    state.redisGet.mockResolvedValue(cached);
    const initial = await request();
    const etag = initial.headers.get('ETag');
    expect(etag).toMatch(/^W\//);
    const conditional = () =>
      createCmsFrontendRoutes().request('http://delivery.example/', { headers: { 'If-None-Match': etag! } });
    const hit = await conditional();
    expect(hit.status).toBe(304);
    expect(hit.headers.get('ETag')).toBe(etag);
    expect(hit.headers.get('X-Cms-Cache')).toBe(mode === 'static' ? 'static' : 'redis');
    expect(await hit.text()).toBe('');
    expect(state.render).not.toHaveBeenCalled();

    state.run.mockImplementation((run: () => Promise<unknown>) =>
      withCmsGenerationContext({ siteId: 3, ...captured, visibilityEpoch: 3, candidate: false }, run),
    );
    const refreshed = await conditional();
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get('ETag')).not.toBe(etag);
    expect(refreshed.headers.get('Cache-Control')).toBe('no-cache');
    expect(state.render).toHaveBeenCalledOnce();
  });
  it.each(['static', 'dynamic'])(
    'bypasses %s cached HTML after visibility is restored at a newer epoch',
    async (mode) => {
      state.site.staticMode = mode;
      state.run.mockImplementation((run: () => Promise<unknown>) =>
        withCmsGenerationContext({ siteId: 3, ...captured, visibilityEpoch: 4, candidate: false }, run),
      );
      state.readStatic.mockResolvedValue(stampCmsDeliveryMarkers(html.replace('fresh', 'stale'), captured));
      state.redisGet.mockResolvedValue(stampCmsDeliveryMarkers(html.replace('fresh', 'stale'), captured));
      const response = await request();
      expect(response.headers.get('X-Cms-Visibility-Epoch')).toBe('4');
      expect(response.headers.get('Cache-Control')).toBe('no-cache');
      expect(await readCmsDeliveryMarkers(await response.text())).toEqual({
        generationId: 17,
        releaseId: 8,
        visibilityEpoch: 4,
      });
      expect(state.readStatic).not.toHaveBeenCalled();
      expect(state.redisGet).not.toHaveBeenCalled();
      expect(state.redisSet).not.toHaveBeenCalled();
      expect(state.render).toHaveBeenCalledOnce();
    },
  );
  it.each(['static', 'dynamic'])(
    'rejects %s bytes that carry an old generation even if runtime overlays are clear',
    async (mode) => {
      state.site.staticMode = mode;
      const stale = stampCmsDeliveryMarkers(html.replace('fresh', 'stale'), { ...captured, generationId: 16 });
      state.readStatic.mockResolvedValue(stale);
      state.redisGet.mockResolvedValue(stale);
      const response = await request();
      expect(await response.text()).toContain('fresh content');
      expect(state.render).toHaveBeenCalledOnce();
      expect(response.headers.get('X-Cms-Cache')).toBeNull();
    },
  );
  it('identifies an unpublished site explicitly instead of omitting marker headers', async () => {
    state.site.staticMode = 'dynamic';
    state.run.mockImplementation((run: () => Promise<unknown>) =>
      withCmsDeliverySnapshot(
        { generationId: null, releaseId: null, visibilityEpoch: 5, capturedVisibilityEpoch: null },
        run,
      ),
    );
    const response = await request();
    expect(response.headers.get('X-Cms-Generation')).toBe('null');
    expect(response.headers.get('X-Cms-Release')).toBe('null');
    expect(await readCmsDeliveryMarkers(await response.text())).toEqual({
      generationId: null,
      releaseId: null,
      visibilityEpoch: 5,
    });
  });

  it('coalesces concurrent anonymous renders of the same path into one SSR pass', async () => {
    state.site.staticMode = 'dynamic';
    let releaseRender!: () => void;
    state.render.mockImplementation(
      () =>
        new Promise((resolveRelease) => {
          releaseRender = () =>
            resolveRelease({ status: 200, kind: 'home', html: stampCmsDeliveryMarkers(html, cmsDeliverySnapshot()) });
        }),
    );
    const app = createCmsFrontendRoutes();
    const first = app.request('http://delivery.example/');
    const second = app.request('http://delivery.example/');
    // 等两个请求都到达渲染点后释放：第二次应复用第一次的在途渲染，而非再调一次 SSR
    await vi.waitFor(() => expect(state.render).toHaveBeenCalledTimes(1));
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    expect(state.render).toHaveBeenCalledTimes(1);
    releaseRender();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(await r1.text()).toContain('fresh content');
    expect(await r2.text()).toContain('fresh content');
    expect(state.render).toHaveBeenCalledTimes(1);
  });

  it('does not coalesce renders across different delivery snapshots', async () => {
    state.site.staticMode = 'dynamic';
    let releaseFirst!: () => void;
    state.render.mockImplementationOnce(
      () =>
        new Promise((resolveRelease) => {
          releaseFirst = () =>
            resolveRelease({ status: 200, kind: 'home', html: stampCmsDeliveryMarkers(html, { ...captured }) });
        }),
    );
    const app = createCmsFrontendRoutes();
    const first = app.request('http://delivery.example/');
    await vi.waitFor(() => expect(state.render).toHaveBeenCalledTimes(1));
    // 同一代次内可见性 epoch 推进：第二请求的交付标记与缓存写回目标已不同，必须独立渲染
    state.cacheEpoch = '17:3:redis-epoch';
    state.run.mockImplementation((run: () => Promise<unknown>) =>
      withCmsGenerationContext({ siteId: 3, ...captured, visibilityEpoch: 3, candidate: false }, run),
    );
    const second = app.request('http://delivery.example/');
    await vi.waitFor(() => expect(state.render).toHaveBeenCalledTimes(2));
    releaseFirst();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.headers.get('X-Cms-Visibility-Epoch')).toBe('2');
    expect(r2.headers.get('X-Cms-Visibility-Epoch')).toBe('3');
    expect(await readCmsDeliveryMarkers(await r1.text())).toEqual({
      generationId: 17,
      releaseId: 8,
      visibilityEpoch: 2,
    });
    expect(await readCmsDeliveryMarkers(await r2.text())).toEqual({
      generationId: 17,
      releaseId: 8,
      visibilityEpoch: 3,
    });
    expect(state.render).toHaveBeenCalledTimes(2);
  });

  it.each(['/', '/p/member-benefits/', '/benefits/index.html', '/__cms/delivery/benefits/'])(
    'does not cache or revalidate a member audience at %s',
    async (path) => {
      state.audience.mockResolvedValue({ requiresDynamic: true });
      state.viewer = { type: 'member', memberId: 42, tenantId: null, identifier: 'qa-member' };
      state.render.mockImplementation(async (_site, _base, _path, _template, viewer) => ({
        status: 200,
        kind: 'page',
        dynamicAudience: true,
        html: viewer.member ? '<p>VIP payload</p>' : '<p>public</p>',
      }));
      const app = createCmsFrontendRoutes();
      const member = await app.request(`http://delivery.example${path}`, {
        headers: { Authorization: 'Bearer fixture' },
      });
      const guest = await app.request(`http://delivery.example${path}`);
      expect(member.headers.get('Cache-Control')).toBe('private, no-store');
      expect(guest.headers.get('Cache-Control')).toBe('private, no-store');
      expect(member.headers.get('Vary')).toBe('Authorization, Cookie');
      expect(member.headers.get('ETag')).toBeNull();
      expect(await member.text()).toContain('VIP payload');
      expect(await guest.text()).not.toContain('VIP payload');
      expect(state.render.mock.calls[0][4].member).toMatchObject({ memberId: 42, tenantId: null });
      expect(state.readStatic).not.toHaveBeenCalled();
      expect(state.redisGet).not.toHaveBeenCalled();
      expect(state.redisSet).not.toHaveBeenCalled();
    },
  );
});
