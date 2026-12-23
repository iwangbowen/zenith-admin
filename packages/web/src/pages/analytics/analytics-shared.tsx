/** 行为分析各 Tab 共用的小型 UI 组件：环比涨跌、区块标题、图表占位 */
import type { ReactNode } from 'react';
import { Empty, Typography } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';

export function DeltaText({
  value,
  suffix = '%',
  current,
}: Readonly<{ value: number | null; suffix?: string; current?: number }>) {
  if (value === null) return <Typography.Text type="tertiary">无上期基线</Typography.Text>;
  if (value === 0) return <span style={{ color: 'var(--semi-color-text-2)' }}>持平</span>;
  // 极小基线上期量（由当前值与涨跌幅反推 <10）时百分比无统计意义，避免 ▲4000% 这类误导数字；-100% 附近反推不稳定不适用
  if (suffix === '%' && current != null && value > -99.95) {
    const prev = (current * 100) / (100 + value);
    if (prev > 0 && prev < 10) return <Typography.Text type="tertiary">基线不足</Typography.Text>;
  }
  const positive = value > 0;
  return (
    <span style={{ color: positive ? 'var(--semi-color-success)' : 'var(--semi-color-danger)', fontWeight: 600 }}>
      {positive ? '▲' : '▼'} {Math.abs(value).toFixed(1)}
      {suffix}
    </span>
  );
}

export function SectionHeader({
  title,
  description,
  extra,
}: Readonly<{ title: string; description?: string; extra?: ReactNode }>) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div>
        <Typography.Title heading={5} style={{ margin: 0 }}>
          {title}
        </Typography.Title>
        {description ? <Typography.Text type="tertiary">{description}</Typography.Text> : null}
      </div>
      {extra}
    </div>
  );
}

/** 图表 / 榜单无数据时的占位：加载中显示统一加载动画，否则显示空态 */
export function ChartPlaceholder({
  loading,
  description = '暂无数据',
}: Readonly<{ loading: boolean; description?: string }>) {
  if (loading) return <PageLoading inline />;
  return <Empty description={description} />;
}
