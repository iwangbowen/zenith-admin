import { OpenAPIHono } from '@hono/zod-openapi';
import { fileStorageConfigContract } from '@zenith/shared/platform';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { ErrorResponse, jsonContent, okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  configureOssUploadCors,
  configureStorageUploadCors,
  readUploadCorsRules,
  saveUploadCorsOrigins,
  listFileStorageConfigs,
  getDefaultFileStorageConfig,
  createFileStorageConfig,
  updateFileStorageConfig,
  setDefaultFileStorageConfig,
  deleteFileStorageConfig,
  getFileStorageConfigBeforeAudit,
  getFileStorageConfig,
  probeFileStorageConfigBucketAccess,
  probeDraftFileStorageConfigBucketAccess,
  updateDraftFileStorageConfigBucketAccess,
  updateFileStorageConfigBucketAccess,
  testFileStorageConfig,
  testExistingFileStorageConfig,
} = lazyService(() => import('../../services/files/file-storage-configs.service'));
const { probeOssUploadCors } = lazyService(() => import('../../services/files/oss-upload-cors'));
const { probeStorageUploadCors } = lazyService(() => import('../../services/files/storage-upload-cors'));

const fileStorageConfigsRouter = new OpenAPIHono({ defaultHook: validationHook });

const testFailedResponse = { 400: { content: jsonContent(ErrorResponse), description: '测试失败' } } as const;
const defaultRoute = defineContractRoute(fileStorageConfigContract.defaultConfig, {
  handler: async (c) => c.json(okBody(await getDefaultFileStorageConfig()), 200),
});
const testRoute = defineContractRoute(fileStorageConfigContract.test, {
  responses: testFailedResponse,
  handler: async (c) => {
    const result = await testFileStorageConfig(c.req.valid('json'));
    return c.json(okBody(null, result.message), 200);
  },
});

const testExistingRoute = defineContractRoute(fileStorageConfigContract.testExisting, {
  responses: testFailedResponse,
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const result = await testExistingFileStorageConfig(id, c.req.valid('json'));
    return c.json(okBody(null, result.message), 200);
  },
});
const probeOssUploadCorsRoute = defineContractRoute(fileStorageConfigContract.probeOssUploadCors, {
  handler: async (c) => c.json(okBody(await probeOssUploadCors(c.req.valid('json'))), 200),
});
const configureOssUploadCorsRoute = defineContractRoute(fileStorageConfigContract.configureOssUploadCors, {
  handler: async (c) => {
    const input = c.req.valid('json');
    const result = await configureOssUploadCors(input);
    setAuditAfterData(c, { bucket: input.ossBucket, origin: input.origin, ...result });
    return c.json(okBody(result), 200);
  },
});
const probeUploadCorsRoute = defineContractRoute(fileStorageConfigContract.probeUploadCors, {
  handler: async (c) => c.json(okBody(await probeStorageUploadCors(c.req.valid('json'))), 200),
});
const configureUploadCorsRoute = defineContractRoute(fileStorageConfigContract.configureUploadCors, {
  handler: async (c) => {
    const input = c.req.valid('json');
    const result = await configureStorageUploadCors(input);
    const target =
      input.target === 'saved'
        ? { id: input.id, provider: input.storage.provider }
        : { provider: input.config.provider };
    setAuditAfterData(c, { ...target, origin: input.origin, ...result });
    return c.json(okBody(result), 200);
  },
});
const readUploadCorsRulesRoute = defineContractRoute(fileStorageConfigContract.readUploadCorsRules, {
  handler: async (c) => c.json(okBody(await readUploadCorsRules(c.req.valid('json'))), 200),
});
const updateUploadCorsOriginsRoute = defineContractRoute(fileStorageConfigContract.updateUploadCorsOrigins, {
  handler: async (c) => {
    const { before, after, changed, provider, storageName } = await saveUploadCorsOrigins(c.req.valid('json'));
    setAuditBeforeData(c, { provider, storageName, origins: before });
    setAuditAfterData(c, { provider, storageName, origins: after });
    return c.json(okBody({ changed }), 200);
  },
});
const probeDraftBucketAccessRoute = defineContractRoute(fileStorageConfigContract.probeDraftBucketAccess, {
  handler: async (c) => c.json(okBody(await probeDraftFileStorageConfigBucketAccess(c.req.valid('json'))), 200),
});
const updateDraftBucketAccessRoute = defineContractRoute(fileStorageConfigContract.updateDraftBucketAccess, {
  handler: async (c) => {
    const { config, changes } = c.req.valid('json');
    setAuditBeforeData(c, await probeDraftFileStorageConfigBucketAccess(config));
    const info = await updateDraftFileStorageConfigBucketAccess(config, changes);
    setAuditAfterData(c, info);
    return c.json(okBody(info, 'Bucket 权限已更新'), 200);
  },
});
const setDefaultRoute = defineContractRoute(fileStorageConfigContract.setDefault, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const before = await getFileStorageConfigBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    return c.json(okBody(await setDefaultFileStorageConfig(id), '默认文件服务已更新'), 200);
  },
});
const probeBucketAccessRoute = defineContractRoute(fileStorageConfigContract.probeBucketAccess, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await probeFileStorageConfigBucketAccess(id)), 200);
  },
});
const updateBucketAccessRoute = defineContractRoute(fileStorageConfigContract.updateBucketAccess, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const before = await getFileStorageConfigBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    return c.json(okBody(await updateFileStorageConfigBucketAccess(id, c.req.valid('json')), 'Bucket 权限已更新'), 200);
  },
});

mountCrud(
  fileStorageConfigsRouter,
  fileStorageConfigContract,
  {
    list: listFileStorageConfigs,
    get: getFileStorageConfig,
    create: createFileStorageConfig,
    update: updateFileStorageConfig,
    remove: deleteFileStorageConfig,
  },
  {},
  [
    defaultRoute,
    testRoute,
    testExistingRoute,
    probeOssUploadCorsRoute,
    configureOssUploadCorsRoute,
    probeUploadCorsRoute,
    configureUploadCorsRoute,
    readUploadCorsRulesRoute,
    updateUploadCorsOriginsRoute,
    probeDraftBucketAccessRoute,
    updateDraftBucketAccessRoute,
    setDefaultRoute,
    probeBucketAccessRoute,
    updateBucketAccessRoute,
  ],
);

export default fileStorageConfigsRouter;
