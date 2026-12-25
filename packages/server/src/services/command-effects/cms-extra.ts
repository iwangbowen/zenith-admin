import { cleanupCmsOrphanDeployments } from '../cms/cms-deployment-retention.service';
import { pushCmsUrls } from '../cms/cms-push.service';
import { activateCmsRelease } from '../cms/cms-releases.service';
import { cropCmsResource } from '../cms/cms-resources.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerCmsExtraCommandEffects(): void {
  registerPayloadEffect('cms.deployment.retention.orphans.cleanup.post', async ({ input }) =>
    cleanupCmsOrphanDeployments(inputBody(input) as unknown as Parameters<typeof cleanupCmsOrphanDeployments>[0]),
  );
  registerPayloadEffect('cms.releases.id.activate.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    const body = inputBody(input) as { expectedGenerationId: number | null };
    return activateCmsRelease(id, body.expectedGenerationId ?? null);
  });
  registerPayloadEffect('cms.releases.id.rollback.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    const body = inputBody(input) as { expectedGenerationId: number | null };
    return activateCmsRelease(id, body.expectedGenerationId ?? null, true);
  });
  registerPayloadEffect('cms.resources.id.crop.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return cropCmsResource(id, inputBody(input) as Parameters<typeof cropCmsResource>[1]);
  });
  registerPayloadEffect('cms.seo.push.post', async ({ input }) => {
    const body = inputBody(input) as {
      siteId: number;
      urls: string[];
      engines?: Parameters<typeof pushCmsUrls>[2];
    };
    return pushCmsUrls(body.siteId, body.urls, body.engines);
  });
}
