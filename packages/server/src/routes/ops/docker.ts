import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { dockerContract } from '@zenith/shared/ops';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const {
  listContainers,
  getContainerLogs,
  getContainerStats,
  inspectContainer,
  listImages,
  listNetworks,
  listVolumes,
  listContainerFiles,
  readContainerFile,
} = lazyService(() => import('../../services/ops/docker.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

/** Docker daemon 不可达时清单接口统一回 503，而不是被兜成 500 */
async function unavailableAs503<T>(probe: () => Promise<T>): Promise<T> {
  try {
    return await probe();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(503, { message: `Docker 不可用: ${msg}` });
  }
}

// ─── Containers ───────────────────────────────────────────────────────────────

const listRoute = defineContractRoute(dockerContract.containers, {
  handler: async (c) => c.json(okBody(await unavailableAs503(listContainers)), 200),
});

const startRoute = defineAutoDurableContractRoute(dockerContract.start, {});

const stopRoute = defineAutoDurableContractRoute(dockerContract.stop, {});

const restartRoute = defineAutoDurableContractRoute(dockerContract.restart, {});

const logsRoute = defineContractRoute(dockerContract.logs, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { tail } = c.req.valid('query');
    const logs = await getContainerLogs(id, Number(tail));
    return c.json(okBody({ logs }), 200);
  },
});

const statsRoute = defineContractRoute(dockerContract.stats, {
  handler: async (c) => {
    const stats = await getContainerStats(c.req.valid('param').id);
    return c.json(okBody(stats), 200);
  },
});

const inspectRoute = defineContractRoute(dockerContract.inspect, {
  handler: async (c) => {
    const info = await inspectContainer(c.req.valid('param').id);
    return c.json(okBody(info as unknown as Record<string, unknown>), 200);
  },
});

// ─── Images ──────────────────────────────────────────────────────────────────

const listImagesRoute = defineContractRoute(dockerContract.images, {
  handler: async (c) => c.json(okBody(await unavailableAs503(listImages)), 200),
});

const removeImageRoute = defineAutoDurableContractRoute(dockerContract.removeImage, {});

const pullImageRoute = defineAutoDurableContractRoute(dockerContract.pullImage, {});

// ─── Networks ─────────────────────────────────────────────────────────────────

const listNetworksRoute = defineContractRoute(dockerContract.networks, {
  handler: async (c) => c.json(okBody(await unavailableAs503(listNetworks)), 200),
});

const removeNetworkRoute = defineAutoDurableContractRoute(dockerContract.removeNetwork, {});

const createNetworkRoute = defineAutoDurableContractRoute(dockerContract.createNetwork, {});

// ─── Volumes ──────────────────────────────────────────────────────────────────

const listVolumesRoute = defineContractRoute(dockerContract.volumes, {
  handler: async (c) => c.json(okBody(await unavailableAs503(listVolumes)), 200),
});

const removeVolumeRoute = defineAutoDurableContractRoute(dockerContract.removeVolume, {});

const createVolumeRoute = defineAutoDurableContractRoute(dockerContract.createVolume, {});

// ─── Container file browsing ──────────────────────────────────────────────────

const listContainerFilesRoute = defineContractRoute(dockerContract.containerFiles, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { path } = c.req.valid('query');
    const entries = await listContainerFiles(id, path ?? '/');
    return c.json(okBody(entries), 200);
  },
});

const readContainerFileRoute = defineContractRoute(dockerContract.containerFileContent, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { path } = c.req.valid('query');
    const content = await readContainerFile(id, path);
    return c.json(okBody({ content }), 200);
  },
});

// ─── Prune ────────────────────────────────────────────────────────────────────

const pruneContainersRoute = defineAutoDurableContractRoute(dockerContract.pruneContainers, {});

const pruneImagesRoute = defineAutoDurableContractRoute(dockerContract.pruneImages, {});

const pruneNetworksRoute = defineAutoDurableContractRoute(dockerContract.pruneNetworks, {});

const pruneVolumesRoute = defineAutoDurableContractRoute(dockerContract.pruneVolumes, {});

const pruneSystemRoute = defineAutoDurableContractRoute(dockerContract.pruneSystem, {});

router.openapiRoutes([
  listRoute,
  startRoute,
  stopRoute,
  restartRoute,
  logsRoute,
  statsRoute,
  inspectRoute,
  listImagesRoute,
  removeImageRoute,
  pullImageRoute,
  listNetworksRoute,
  removeNetworkRoute,
  createNetworkRoute,
  listVolumesRoute,
  removeVolumeRoute,
  createVolumeRoute,
  listContainerFilesRoute,
  readContainerFileRoute,
  pruneContainersRoute,
  pruneImagesRoute,
  pruneNetworksRoute,
  pruneVolumesRoute,
  pruneSystemRoute,
] as const);

export default router;
