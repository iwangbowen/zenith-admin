import { OpenAPIHono } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import { processContract } from '@zenith/shared/ops';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { assertRemoteHostAccess } from '../../lib/host-access';
import { lazyService } from '../../lib/lazy-service';
const { listProcesses, getProcessDetail } = lazyService(() => import('../../services/ops/processes.service'));

const processesRouter = new OpenAPIHono({ defaultHook: validationHook });

const listRoute = defineContractRoute(processContract.list, {
  handler: async (c) => {
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await listProcesses(hostId)), 200);
  },
});

// SSE 实时推送：首帧完整列表，之后每 3 秒一帧；心跳保活 30 秒
const streamRoute = defineContractRoute(processContract.stream, {
  handler: async (c) => {
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    return streamSSE(c, async (stream) => {
      // 立即发送 ping 以确保 HTTP 响应头（200 + text/event-stream）即刻送达客户端
      // （@hono/node-server 在第一次写入时才真正刷新响应头）
      await stream.writeSSE({ data: '', event: 'ping' });

      try {
        const data = await listProcesses(hostId);
        await stream.writeSSE({ data: JSON.stringify(data), event: 'processes' });
      } catch {
        /* ignore */
      }

      let pending = false;
      const interval = setInterval(async () => {
        if (pending) return;
        pending = true;
        try {
          const data = await listProcesses(hostId);
          await stream.writeSSE({ data: JSON.stringify(data), event: 'processes' });
        } catch {
          /* ignore */
        } finally {
          pending = false;
        }
      }, 3000);

      const heartbeat = setInterval(() => {
        stream.writeSSE({ data: '', event: 'ping' }).catch(() => undefined);
      }, 30_000);

      const cleanup = () => {
        clearInterval(interval);
        clearInterval(heartbeat);
      };

      c.req.raw.signal.addEventListener('abort', cleanup);

      await new Promise<void>((resolve) => {
        if (c.req.raw.signal.aborted) {
          cleanup();
          resolve();
          return;
        }
        c.req.raw.signal.addEventListener('abort', () => {
          cleanup();
          resolve();
        });
      });
    });
  },
});

const detailRoute = defineContractRoute(processContract.detail, {
  handler: async (c) => {
    const { pid } = c.req.valid('param');
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await getProcessDetail(pid, hostId)), 200);
  },
});

const killRoute = defineAutoDurableContractRoute(processContract.kill, {
  prepare: async (c) => {
    const { pid } = c.req.valid('param');
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    setAuditBeforeData(c, await getProcessDetail(pid, hostId));
  },
});

const priorityRoute = defineAutoDurableContractRoute(processContract.setPriority, {
  prepare: async (c) => {
    const { pid } = c.req.valid('param');
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    setAuditBeforeData(c, await getProcessDetail(pid, hostId));
  },
});

// 静态 /stream 必须先于动态 /{pid} 注册
processesRouter.openapiRoutes([listRoute, streamRoute, detailRoute, killRoute, priorityRoute] as const);

export default processesRouter;
