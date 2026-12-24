import { useListScope } from '@/lib/page-search';

const SITE_LISTS = ['cmsReleases', 'cmsDelivery', 'cmsDeploymentCapacity'] as const;

/** These panels share a site, while the task and artifact filters have their own site field. */
export function usePublishingSite() {
  return useListScope('siteId', SITE_LISTS);
}
