import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';

export function usePaymentOrderEntry(activeTab: 'list' | 'stats', applyKeyword: (keyword: string) => void) {
  const detail = useTabScopedSelection<number>(activeTab, 'list');
  const [, setDetailId] = detail;
  useListDeepLink(
    ['keyword', 'orderId'],
    ({ keyword, orderId }) => {
      if (keyword) applyKeyword(keyword);
      const id = parseListDeepLinkId(orderId);
      if (id !== undefined) setDetailId(id);
    },
    {
      getNextParams: ({ keyword, orderId }) => (keyword || parseListDeepLinkId(orderId) ? { tab: 'list' } : undefined),
    },
  );
  return detail;
}
