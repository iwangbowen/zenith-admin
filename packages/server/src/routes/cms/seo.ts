import { OpenAPIHono } from '@hono/zod-openapi';
import { cmsSeoContract } from '@zenith/shared/cms';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import {
  listCmsRedirects,
  createCmsRedirect,
  updateCmsRedirect,
  deleteCmsRedirect,
  ensureCmsRedirectExists,
  mapCmsRedirect,
} from '../../services/cms/cms-redirects.service';
import {
  listCmsLinkWords,
  createCmsLinkWord,
  updateCmsLinkWord,
  deleteCmsLinkWord,
  ensureCmsLinkWordExists,
  mapCmsLinkWord,
} from '../../services/cms/cms-link-words.service';

import { mapAsyncTask, submitAsyncTask } from '../../lib/task-center';
import { lazyService } from '../../lib/lazy-service';
const { pushCmsUrls, listCmsPushLogs } = lazyService(() => import('../../services/cms/cms-push.service'));
const { assertSiteAccess, ensureCmsSiteExists } = lazyService(() => import('../../services/cms/cms-sites.service'));
const { assertAllCmsSiteChannelsAccess } = lazyService(() => import('../../services/cms/cms-channels.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

// ─── 301 重定向 ───────────────────────────────────────────────────────────────
const listRedirects = defineContractRoute(cmsSeoContract.redirectList, {
  handler: async (c) => c.json(okBody(await listCmsRedirects(c.req.valid('query'))), 200),
});

const createRedirect = defineContractRoute(cmsSeoContract.redirectCreate, {
  handler: async (c) => c.json(okBody(await createCmsRedirect(c.req.valid('json')), '创建成功'), 200),
});

const updateRedirect = defineContractRoute(cmsSeoContract.redirectUpdate, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, mapCmsRedirect(await ensureCmsRedirectExists(id)));
    return c.json(okBody(await updateCmsRedirect(id, c.req.valid('json')), '更新成功'), 200);
  },
});

const deleteRedirect = defineContractRoute(cmsSeoContract.redirectRemove, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, mapCmsRedirect(await ensureCmsRedirectExists(id)));
    await deleteCmsRedirect(id);
    return c.json(okBody(null, '删除成功'), 200);
  },
});

// ─── 内链词 ───────────────────────────────────────────────────────────────────
const listLinkWords = defineContractRoute(cmsSeoContract.linkWordList, {
  handler: async (c) => c.json(okBody(await listCmsLinkWords(c.req.valid('query'))), 200),
});

const createLinkWord = defineContractRoute(cmsSeoContract.linkWordCreate, {
  handler: async (c) => c.json(okBody(await createCmsLinkWord(c.req.valid('json')), '创建成功'), 200),
});

const updateLinkWord = defineContractRoute(cmsSeoContract.linkWordUpdate, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, mapCmsLinkWord(await ensureCmsLinkWordExists(id)));
    return c.json(okBody(await updateCmsLinkWord(id, c.req.valid('json')), '更新成功'), 200);
  },
});

const deleteLinkWord = defineContractRoute(cmsSeoContract.linkWordRemove, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, mapCmsLinkWord(await ensureCmsLinkWordExists(id)));
    await deleteCmsLinkWord(id);
    return c.json(okBody(null, '删除成功'), 200);
  },
});

// ─── 搜索引擎推送 ─────────────────────────────────────────────────────────────
const pushRoute = defineContractRoute(cmsSeoContract.push, {
  handler: async (c) => {
    const { siteId, urls, engines } = c.req.valid('json');
    return c.json(okBody(await pushCmsUrls(siteId, urls, engines), '推送完成'), 200);
  },
});

const pushLogsRoute = defineContractRoute(cmsSeoContract.pushLogs, {
  handler: async (c) => c.json(okBody(await listCmsPushLogs(c.req.valid('query'))), 200),
});

// ─── 死链检测（任务中心执行）──────────────────────────────────────────────────
const deadlinkRoute = defineContractRoute(cmsSeoContract.deadlinkCheck, {
  handler: async (c) => {
    const { siteId } = c.req.valid('json');
    const site = await ensureCmsSiteExists(siteId);
    await assertSiteAccess(siteId);
    await assertAllCmsSiteChannelsAccess(siteId);
    const row = await submitAsyncTask({
      taskType: 'cms-deadlink-check',
      title: `CMS 死链检测（${site.name}）`,
      payload: { siteId },
    });
    return c.json(okBody(mapAsyncTask(row), '任务已提交，可在任务中心查看进度与坏链明细'), 200);
  },
});

router.openapiRoutes([
  listRedirects,
  createRedirect,
  updateRedirect,
  deleteRedirect,
  listLinkWords,
  createLinkWord,
  updateLinkWord,
  deleteLinkWord,
  pushRoute,
  pushLogsRoute,
  deadlinkRoute,
] as const);

export default router;
