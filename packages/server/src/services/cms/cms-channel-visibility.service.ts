import { eq } from 'drizzle-orm';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import { cmsChannels } from '../../db/schema';
import { memoCmsBuild, memoCmsRender } from './cms-build-context';

import { resolveEffectivelyEnabledChannelIds } from '@zenith/shared/cms';
export { resolveEffectivelyEnabledChannelIds } from '@zenith/shared/cms';

export async function getEffectivelyEnabledCmsChannelIds(
  siteId: number,
  executor: DbExecutor = db,
): Promise<Set<number>> {
  const key = `enabled-channels:${siteId}`;
  const load = () =>
    memoCmsBuild(key, async () => {
      const rows = await executor
        .select({
          id: cmsChannels.id,
          parentId: cmsChannels.parentId,
          status: cmsChannels.status,
        })
        .from(cmsChannels)
        .where(eq(cmsChannels.siteId, siteId));
      return resolveEffectivelyEnabledChannelIds(rows);
    });
  return new Set(await (executor === db ? memoCmsRender(key, load) : load()));
}

export async function isCmsChannelEffectivelyEnabled(
  siteId: number,
  channelId: number,
  executor: DbExecutor = db,
): Promise<boolean> {
  const ids = await getEffectivelyEnabledCmsChannelIds(siteId, executor);
  return ids.has(channelId);
}
