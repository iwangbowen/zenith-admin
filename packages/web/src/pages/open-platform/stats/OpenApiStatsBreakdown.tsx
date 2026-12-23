import { memo, useMemo } from 'react';
import { Typography } from '@douyinfe/semi-ui';
import { OPEN_APP_ENVIRONMENT_LABELS } from '@zenith/shared/open-platform';
import type { OpenApiStatsOverview } from '@zenith/shared/open-platform';
import { BarChart, ChartCard, PieChart, chartOptions, makeBarSpec, makePieSpec } from '@/components/charts';
import type { ChartPalette } from '@/components/charts';

interface Props {
  readonly overview: OpenApiStatsOverview | undefined;
  readonly loading: boolean;
  readonly error: boolean;
  readonly palette: ChartPalette;
}

const AUTH_CHANNEL_LABELS = { bearer: 'Bearer', signature: 'HMAC 签名' };
const STATUS_LIMIT = 10;
const CHART_HEIGHT = 260;

export const OpenApiStatsBreakdown = memo(function OpenApiStatsBreakdown({ overview, loading, error, palette }: Props) {
  const { byEnvironment, logBreakdown } = overview ?? {};
  const charts = useMemo(() => {
    const environments = (byEnvironment ?? [])
      .filter(({ count }) => count > 0)
      .map(({ environment, count }) => ({
        label: OPEN_APP_ENVIRONMENT_LABELS[environment],
        count,
        color: environment === 'production' ? palette.primary : palette.warning,
      }));
    const channels = (logBreakdown?.byAuthChannel ?? []).map(({ authChannel, count }) => ({
      label: authChannel ? AUTH_CHANNEL_LABELS[authChannel] : '未记录',
      count,
      color:
        authChannel === 'bearer' ? palette.active : authChannel === 'signature' ? palette.dataColors[4] : palette.text2,
    }));
    const methods = [...(logBreakdown?.byMethod ?? [])].sort(
      (a, b) => b.count - a.count || a.method.localeCompare(b.method),
    );
    const statuses = [...(logBreakdown?.byStatusCode ?? [])]
      .sort((a, b) => b.count - a.count || a.statusCode - b.statusCode)
      .slice(0, STATUS_LIMIT)
      .map(({ statusCode, count }) => ({ label: String(statusCode), count }));

    const composition = (data: typeof environments) =>
      makePieSpec({
        data,
        categoryField: 'label',
        valueField: 'count',
        palette,
        colors: data.map(({ color }) => color),
        tooltipKey: '调用次数',
      });
    const counts = (data: readonly unknown[], xField: string, color: string) =>
      makeBarSpec({
        data,
        xField,
        palette,
        horizontal: true,
        showLabel: true,
        categoryAxisWidth: 68,
        series: [{ field: 'count', name: '调用次数', color }],
      });

    return {
      environment: composition(environments),
      auth: composition(channels),
      method: counts(methods, 'method', palette.active),
      status: counts(statuses, 'label', palette.primary),
    };
  }, [byEnvironment, logBreakdown, palette]);

  const environmentEmpty = byEnvironment?.some(({ count }) => count > 0) ? undefined : '暂无调用数据';
  const logsEmpty = logBreakdown?.sampleCount ? undefined : '所选范围内暂无原始调用日志';
  const empty = error ? '统计加载失败' : undefined;
  const eligibleLogCount = logBreakdown?.sampleCount.toLocaleString();
  const logScope = eligibleLogCount === undefined ? '原始日志' : `原始日志 ${eligibleLogCount} 条`;

  return (
    <div className="chart-grid" style={{ marginBottom: 16 }}>
      <ChartCard title="环境调用分布" loading={loading} height={CHART_HEIGHT} empty={empty ?? environmentEmpty}>
        <PieChart {...charts.environment} options={chartOptions} height={CHART_HEIGHT} />
      </ChartCard>
      <ChartCard
        title="鉴权通道分布"
        extra={
          <Typography.Text type="tertiary" size="small">
            {logScope}
          </Typography.Text>
        }
        loading={loading}
        height={CHART_HEIGHT}
        empty={empty ?? logsEmpty}
      >
        <PieChart {...charts.auth} options={chartOptions} height={CHART_HEIGHT} />
      </ChartCard>
      <ChartCard
        title="请求方法分布"
        extra={
          <Typography.Text type="tertiary" size="small">
            {logScope}
          </Typography.Text>
        }
        loading={loading}
        height={CHART_HEIGHT}
        empty={empty ?? logsEmpty}
      >
        <BarChart {...charts.method} options={chartOptions} height={CHART_HEIGHT} />
      </ChartCard>
      <ChartCard
        title="HTTP 状态码 Top 10"
        extra={
          <Typography.Text type="tertiary" size="small">
            {logScope}
          </Typography.Text>
        }
        loading={loading}
        height={CHART_HEIGHT}
        empty={empty ?? logsEmpty}
      >
        <BarChart {...charts.status} options={chartOptions} height={CHART_HEIGHT} />
      </ChartCard>
    </div>
  );
});
