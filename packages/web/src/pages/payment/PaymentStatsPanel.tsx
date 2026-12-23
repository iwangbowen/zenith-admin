import React, { useMemo } from 'react';
import { customField, enumField, optionalEnumField, optionalNumberField, usePageSearch } from '@/lib/page-search';
import { formatYuan } from '@/utils/payment';
import { Banner, Select } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import {
  AreaChart,
  BarChart,
  PieChart,
  chartOptions,
  makeAreaSpec,
  makeBarSpec,
  makePieSpec,
  useChartPalette,
  StatCard,
  StatGrid,
} from '@/components/charts';
import {
  PAYMENT_APP_ENVIRONMENT_OPTIONS,
  PAYMENT_APP_ENVIRONMENTS,
  PAYMENT_CHANNELS,
  PAYMENT_METHODS,
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_CHANNEL_OPTIONS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  PAYMENT_ORDER_STATUS_LABELS,
} from '@zenith/shared/payment';
import type { PaymentChannel, PaymentMethod, PaymentOrderStatus } from '@zenith/shared/payment';
import { usePaymentStats, usePaymentTrend, type PaymentStatsFilters } from '@/hooks/queries/payment-stats';
import { usePaymentAppList } from '@/hooks/queries/payment-apps';
import { usePaymentChannelAccounts } from '@/hooks/queries/payment-recon';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';

const yuan = formatYuan;

const CHANNEL_COLORS: Record<string, string> = { wechat: '#10b981', alipay: '#3b82f6' };
const STATUS_COLORS: Record<string, string> = {
  pending: '#9ca3af',
  paying: '#3b82f6',
  success: '#10b981',
  closed: '#6b7280',
  refunding: '#f59e0b',
  refunded: '#f97316',
  failed: '#ef4444',
};

const DAYS_OPTIONS = [
  { label: '最近 7 天', value: 7 },
  { label: '最近 30 天', value: 30 },
  { label: '最近 90 天', value: 90 },
];
const statsSearch = {
  'stats.days': customField<number>({
    parse: (raw) => DAYS_OPTIONS.find(({ value }) => String(value) === raw)?.value ?? 30,
    serialize: (value) => (value === 30 ? null : String(value)),
  }),
  'stats.environment': enumField(PAYMENT_APP_ENVIRONMENTS, 'production'),
  'stats.applicationId': optionalNumberField({ integer: true, positive: true }),
  'stats.accountId': optionalNumberField({ integer: true, positive: true }),
  'stats.channel': optionalEnumField(PAYMENT_CHANNELS),
  'stats.payMethod': optionalEnumField(PAYMENT_METHODS),
};

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--semi-color-text-0)',
  marginBottom: 12,
};

export default function PaymentStatsPanel() {
  const palette = useChartPalette();
  const { values, set: setStatsSearch } = usePageSearch(statsSearch);
  const {
    'stats.days': days,
    'stats.environment': environment,
    'stats.applicationId': applicationId,
    'stats.accountId': accountId,
    'stats.channel': channel,
    'stats.payMethod': payMethod,
  } = values;
  const filters = { environment, applicationId, accountId, channel, payMethod };
  const statsQuery = usePaymentStats(filters);
  const trendQuery = usePaymentTrend(days, filters);
  const apps = usePaymentAppList({ page: 1, pageSize: 100 });
  const accounts = usePaymentChannelAccounts();
  const stats = statsQuery.data ?? null;
  const trend = trendQuery.data ?? [];

  function handleDaysChange(d: number) {
    setStatsSearch({ 'stats.days': d });
  }

  const channelData = (stats?.byChannel ?? []).map((c) => ({
    name: PAYMENT_CHANNEL_LABELS[c.channel as PaymentChannel] ?? c.channel,
    amount: Number((c.amount / 100).toFixed(2)),
    count: c.count,
    fill: CHANNEL_COLORS[c.channel] ?? '#6b7280',
  }));
  const statusData = (stats?.byStatus ?? []).map((s) => ({
    name: PAYMENT_ORDER_STATUS_LABELS[s.status as PaymentOrderStatus] ?? s.status,
    value: s.count,
    fill: STATUS_COLORS[s.status] ?? '#6b7280',
  }));
  const payMethodData = (stats?.byPayMethod ?? [])
    .filter((m) => m.amount > 0 || m.count > 0)
    .map((m) => ({
      name: PAYMENT_METHOD_LABELS[m.payMethod as PaymentMethod] ?? m.payMethod,
      amount: Number((m.amount / 100).toFixed(2)),
      count: m.count,
    }))
    .sort((a, b) => b.amount - a.amount);
  const bizTypeData = (stats?.byBizType ?? []).map((b) => ({
    name: b.bizType || '（未标记）',
    value: b.amount,
    count: b.count,
  }));
  const trendData = trend.map((p) => ({
    date: p.date.slice(5),
    amount: Number((p.amount / 100).toFixed(2)),
    refundAmount: Number((p.refundAmount / 100).toFixed(2)),
    count: p.count,
  }));

  const trendSpec = useMemo(
    () =>
      makeAreaSpec({
        data: trendData,
        xField: 'date',
        series: [
          { field: 'amount', name: '收款金额', color: '#10b981' },
          { field: 'refundAmount', name: '退款金额', color: '#f97316' },
        ],
        palette,
        fillOpacity: 0.25,
        tooltip: { value: (v) => `¥${v}` },
      }),
    [palette, trendData],
  );

  const channelSpec = useMemo(
    () =>
      makeBarSpec({
        data: channelData,
        xField: 'name',
        series: [{ field: 'amount', name: '成功金额', color: '#10b981' }],
        palette,
        colorByDatum: (d) => String(d?.['fill'] ?? '#6b7280'),
        tooltip: { value: (v) => `¥${Number(v).toFixed(2)}` },
      }),
    [channelData, palette],
  );

  const statusSpec = useMemo(
    () =>
      makePieSpec({
        data: statusData,
        categoryField: 'name',
        valueField: 'value',
        donut: true,
        colors: statusData.map((d) => d.fill),
        palette,
        valueUnit: '单',
      }),
    [palette, statusData],
  );

  const payMethodSpec = useMemo(
    () =>
      makeBarSpec({
        data: payMethodData,
        xField: 'name',
        series: [{ field: 'amount', name: '成功金额', color: '#3b82f6' }],
        palette,
        tooltip: { value: (v) => `¥${Number(v).toFixed(2)}` },
      }),
    [palette, payMethodData],
  );

  const bizTypeSpec = useMemo(
    () =>
      makePieSpec({
        data: bizTypeData,
        categoryField: 'name',
        valueField: 'value',
        donut: true,
        palette,
        valueFormatter: (v) => yuan(Number(v)),
      }),
    [bizTypeData, palette],
  );

  const countTrendSpec = useMemo(
    () =>
      makeBarSpec({
        data: trendData,
        xField: 'date',
        series: [{ field: 'count', name: '成功笔数', color: '#8b5cf6' }],
        palette,
        tooltip: { value: (v) => `${v} 笔` },
      }),
    [palette, trendData],
  );

  const showInitialLoading = !stats && !trendQuery.data && (statsQuery.isLoading || trendQuery.isLoading);
  const initialError = (!stats ? statsQuery.error : null) ?? (!trendQuery.data ? trendQuery.error : null);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="auto-grid"
        style={{ ['--auto-grid-cols']: 5, ['--auto-grid-min']: '145px' } as React.CSSProperties}
      >
        <Select
          aria-label="统计环境"
          value={filters.environment}
          optionList={[...PAYMENT_APP_ENVIRONMENT_OPTIONS]}
          onChange={(value) =>
            setStatsSearch({
              'stats.environment': value as typeof environment,
              'stats.applicationId': undefined,
              'stats.accountId': undefined,
              'stats.channel': undefined,
              'stats.payMethod': undefined,
            })
          }
        />
        <Select
          aria-label="支付应用"
          placeholder="全部应用"
          showClear
          value={filters.applicationId}
          optionList={(apps.data?.list ?? [])
            .filter((app) => app.environment === filters.environment)
            .map((app) => ({ value: app.id, label: app.name }))}
          onChange={(value) => setStatsSearch({ 'stats.applicationId': value == null ? undefined : Number(value) })}
        />
        <Select
          aria-label="渠道商户号"
          placeholder="全部渠道商户"
          showClear
          value={filters.accountId}
          optionList={(accounts.data ?? [])
            .filter((account) => account.environment === filters.environment)
            .map((account) => ({ value: account.id, label: account.name }))}
          onChange={(value) => setStatsSearch({ 'stats.accountId': value == null ? undefined : Number(value) })}
        />
        <Select
          aria-label="支付渠道"
          placeholder="全部渠道"
          showClear
          value={filters.channel}
          optionList={PAYMENT_CHANNEL_OPTIONS}
          onChange={(value) =>
            setStatsSearch({ 'stats.channel': (value as PaymentStatsFilters['channel']) ?? undefined })
          }
        />
        <Select
          aria-label="支付方式"
          placeholder="全部方式"
          showClear
          value={filters.payMethod}
          optionList={PAYMENT_METHOD_OPTIONS}
          onChange={(value) =>
            setStatsSearch({ 'stats.payMethod': (value as PaymentStatsFilters['payMethod']) ?? undefined })
          }
        />
      </div>
      {showInitialLoading ? (
        <PageLoading inline />
      ) : (
        <>
          {initialError && <Banner type="warning" closeIcon={null} description={initialError.message} />}
          {/* 汇总卡片 */}
          <StatGrid minItemWidth={168}>
            <StatCard
              title="累计成功金额"
              value={stats ? yuan(stats.totalAmount) : EMPTY_PLACEHOLDER}
              accent="var(--semi-color-success)"
            />
            <StatCard
              title="今日成功金额"
              value={stats ? yuan(stats.todayAmount) : EMPTY_PLACEHOLDER}
              sub={stats ? `${stats.todayCount} 笔` : ''}
            />
            <StatCard
              title="支付成功率"
              value={stats ? `${stats.successRate}%` : EMPTY_PLACEHOLDER}
              sub={stats ? `${stats.successCount}/${stats.orderCount} 单` : ''}
              accent="var(--semi-color-primary)"
            />
            <StatCard
              title="累计退款"
              value={stats ? yuan(stats.refundAmount) : EMPTY_PLACEHOLDER}
              sub={stats ? `${stats.refundCount} 笔` : ''}
              accent="var(--semi-color-warning)"
            />
            <StatCard
              title="退款率"
              value={stats ? `${stats.refundRate}%` : EMPTY_PLACEHOLDER}
              accent={stats && stats.refundRate > 20 ? 'var(--semi-color-danger)' : undefined}
            />
            <StatCard title="成功笔均" value={stats ? yuan(stats.avgAmount) : EMPTY_PLACEHOLDER} />
          </StatGrid>

          {/* 收款趋势 */}
          <div className="zx-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={{ ...sectionTitleStyle, marginBottom: 0 }}>收款趋势</div>
              <Select
                size="small"
                value={days}
                onChange={(v) => handleDaysChange(v as number)}
                optionList={DAYS_OPTIONS}
                style={{ width: 130 }}
              />
            </div>
            {trendQuery.isLoading ? (
              <PageLoading inline />
            ) : (
              <AreaChart {...trendSpec} options={chartOptions} height={280} />
            )}
          </div>

          {/* 渠道金额分布 + 支付方式金额分布 */}
          <div className="chart-grid">
            <div className="zx-panel">
              <div style={sectionTitleStyle}>渠道成功金额分布</div>
              <BarChart {...channelSpec} options={chartOptions} height={240} />
            </div>
            <div className="zx-panel">
              <div style={sectionTitleStyle}>支付方式成功金额分布</div>
              <BarChart {...payMethodSpec} options={chartOptions} height={240} />
            </div>
          </div>

          {/* 订单状态分布 + 业务类型金额分布 */}
          <div className="chart-grid">
            <div className="zx-panel">
              <div style={sectionTitleStyle}>订单状态分布</div>
              <PieChart {...statusSpec} options={chartOptions} height={240} />
            </div>
            <div className="zx-panel">
              <div style={sectionTitleStyle}>业务类型成功金额 TOP 10</div>
              <PieChart {...bizTypeSpec} options={chartOptions} height={240} />
            </div>
          </div>

          {/* 成功笔数趋势 */}
          <div className="zx-panel">
            <div style={sectionTitleStyle}>成功笔数趋势</div>
            {trendQuery.isLoading ? (
              <PageLoading inline />
            ) : (
              <BarChart {...countTrendSpec} options={chartOptions} height={220} />
            )}
          </div>
        </>
      )}
    </div>
  );
}
