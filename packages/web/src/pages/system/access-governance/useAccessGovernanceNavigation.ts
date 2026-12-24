import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useReplaceRouterSearchBatch } from '@/hooks/useReplaceRouterSearch';
import { usePageLocation } from '@/lib/page-route-context';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';

const TABS = ['requests', 'grants', 'reviews', 'policies'] as const;
type Tab = (typeof TABS)[number];
const reviewSearch = { campaignId: optionalNumberField({ integer: true, positive: true }) };

export function useAccessGovernanceNavigation(canView: boolean, canReview: boolean, canPolicy: boolean) {
  const fallback = canView ? 'grants' : canReview ? 'reviews' : 'policies';
  const [activeTab, setActiveTab] = useUrlTabState(TABS, fallback);
  const { pathname } = usePageLocation();
  const replaceBatch = useReplaceRouterSearchBatch();
  const {
    values: { campaignId },
    set: setSearch,
  } = usePageSearch(reviewSearch);
  const allowed = activeTab === 'reviews' ? canReview : activeTab === 'policies' ? canPolicy : canView;
  return {
    visibleTab: canReview && campaignId !== undefined ? 'reviews' : allowed ? activeTab : fallback,
    campaignId,
    changeTab: (key: string) =>
      replaceBatch(pathname, () => {
        setActiveTab(key as Tab);
        if (key !== 'reviews') setSearch({ campaignId: undefined }, { replace: true });
      }),
    changeCampaign: (id?: number) =>
      replaceBatch(pathname, () => {
        setActiveTab('reviews');
        setSearch({ campaignId: id }, { replace: true, resetListPages: 'accessReviewsItems' });
      }),
  };
}
