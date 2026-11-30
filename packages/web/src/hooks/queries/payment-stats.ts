import { paymentStatsContract } from '@zenith/shared/payment';
import { contractKey, useApiQuery } from '@/lib/contract-query';
import type { QueryOf } from '@zenith/shared/core';

export type PaymentStatsFilters = NonNullable<QueryOf<typeof paymentStatsContract.stats>>;

export const paymentStatsKeys = {
  stats: contractKey(paymentStatsContract.stats),
  trends: contractKey(paymentStatsContract.trend),
  trend: (days: number) => contractKey(paymentStatsContract.trend, { query: { days } }),
};

export function usePaymentStats(query: PaymentStatsFilters = {}) {
  return useApiQuery(paymentStatsContract.stats, { query });
}

export function usePaymentTrend(days: number, query: PaymentStatsFilters = {}) {
  return useApiQuery(paymentStatsContract.trend, { query: { ...query, days } });
}
