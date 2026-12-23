import { memo, useMemo } from 'react';
import { Empty } from '@douyinfe/semi-ui';
import type { CmsStatOverview } from '@zenith/shared/cms';
import { LineChart, chartOptions, makeLineSpec, useChartPalette } from '@/components/charts';

export type CmsStatsTrendMode = 'traffic' | 'engagement';

export default memo(function CmsStatsTrend({
  data,
  mode = 'traffic',
}: Readonly<{ data: CmsStatOverview['trend']; mode?: CmsStatsTrendMode }>) {
  const palette = useChartPalette();
  const spec = useMemo(
    () =>
      makeLineSpec({
        data,
        xField: 'date',
        palette,
        series: [
          ...(mode === 'traffic'
            ? [
                { field: 'pv', name: '浏览量 PV' },
                { field: 'uv', name: '访客 UV' },
                { field: 'sessions', name: '会话' },
              ]
            : [
                { field: 'reads', name: '有效阅读' },
                { field: 'conversions', name: '成功转化' },
              ]),
        ],
      }),
    [data, mode, palette],
  );
  const fields = mode === 'traffic' ? (['pv', 'uv', 'sessions'] as const) : (['reads', 'conversions'] as const);
  const hasData = data.some((row) => fields.some((field) => (row[field] ?? 0) > 0));
  if (!hasData)
    return <Empty description="当前区间暂无数据，启用采集并发布站点配置后产生趋势" style={{ padding: '48px 0' }} />;
  return <LineChart {...spec} options={chartOptions} height={280} />;
});
