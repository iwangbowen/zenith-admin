import { Button, Descriptions, Divider, Empty, Tag, Typography } from '@douyinfe/semi-ui';
import type { Tenant } from '@zenith/shared/identity';
import AppSideSheet from '@/components/AppSideSheet';
import PageLoading from '@/components/PageLoading';
import { MetricMeter } from '@/components/data-viz/MetricMeter';
import { StatCard, StatGrid } from '@/components/charts/StatCard';
import { useTenantStats } from '@/hooks/queries/tenants';
import './tenant-overview-sheet.css';

interface TenantOverviewSheetProps {
  readonly tenant: Tenant | null;
  readonly visible: boolean;
  readonly onClose: () => void;
}

function renderExpiry(days: number | null, expireAt: string | null) {
  if (days === null) return '永不过期';
  if (days < 0) return <Tag color="red">已过期 {-days} 天</Tag>;
  if (days <= 7) return <Tag color="orange">剩 {days} 天</Tag>;
  return (
    <span>
      剩 {days} 天{expireAt ? `（${expireAt}）` : ''}
    </span>
  );
}

/** 租户概览抽屉：用户配额 + 资源统计 + 基础信息。 */
export default function TenantOverviewSheet({ tenant, visible, onClose }: TenantOverviewSheetProps) {
  const statsQuery = useTenantStats(tenant?.id, visible);
  const stats = statsQuery.data ?? null;
  const userLimit = stats ? (stats.effectiveMaxUsers ?? stats.maxUsers ?? null) : null;
  const userPercent =
    stats && userLimit && userLimit > 0 ? Math.min(100, Math.round((stats.userCount / userLimit) * 100)) : 0;
  const meterTone = userPercent >= 100 ? 'danger' : userPercent >= 80 ? 'warning' : 'primary';

  return (
    <AppSideSheet title={`租户概览 — ${tenant?.name ?? ''}`} visible={visible} onCancel={onClose} width={460}>
      {statsQuery.isFetching && !stats ? (
        <PageLoading inline />
      ) : stats ? (
        <div className="tenant-overview">
          <section className="tenant-overview__usage" aria-label="用户用量">
            <div className="tenant-overview__usage-head">
              <span className="tenant-overview__section-title">用户用量</span>
              {userLimit != null && (
                <span className={`tenant-overview__usage-percent tenant-overview__usage-percent--${meterTone}`}>
                  {userPercent}%
                </span>
              )}
            </div>
            <div className="tenant-overview__usage-count">
              <span className="tenant-overview__usage-used">{stats.userCount}</span>
              <span className="tenant-overview__usage-limit"> / {userLimit ?? '不限'}</span>
            </div>
            {userLimit != null && (
              <MetricMeter
                value={userPercent}
                label="用户用量"
                valueText={`${stats.userCount} / ${userLimit}，${userPercent}%`}
                tone={meterTone}
                height={8}
              />
            )}
            <div className="tenant-overview__usage-meta">
              <span>已使用 {stats.userCount} 人</span>
              <span>
                {userLimit == null ? '未设置用户数上限' : `剩余 ${Math.max(0, userLimit - stats.userCount)} 人`}
              </span>
            </div>
          </section>

          <Divider margin={0} />

          <section className="tenant-overview__statistics" aria-label="租户资源统计">
            <div className="tenant-overview__section-title">资源统计</div>
            <StatGrid minItemWidth={160} gap={12} className="tenant-overview__stats">
              <StatCard title="部门数" value={stats.departmentCount} />
              <StatCard title="角色数" value={stats.roleCount} />
              <StatCard title="岗位数" value={stats.positionCount} />
              <StatCard title="套餐功能数" value={stats.packageFeatureCount} />
            </StatGrid>
          </section>

          <Divider margin={0} />

          <section className="tenant-overview__info" aria-label="租户信息">
            <div className="tenant-overview__section-title">租户信息</div>
            <Descriptions
              align="left"
              size="small"
              data={[
                {
                  key: '状态',
                  value: (
                    // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 租户状态文案为「正常 / 停用」，与通用启用 / 禁用语义不同
                    <Tag color={stats.status === 'enabled' ? 'green' : 'grey'}>
                      {stats.status === 'enabled' ? '正常' : '停用'}
                    </Tag>
                  ),
                },
                { key: '租户编码', value: <Typography.Text code>{stats.code}</Typography.Text> },
                { key: '所用套餐', value: stats.packageName ?? '未分配' },
                { key: '到期时间', value: renderExpiry(stats.daysToExpire, stats.expireAt) },
              ]}
            />
          </section>
        </div>
      ) : statsQuery.isError ? (
        <Empty description="租户概览加载失败">
          <Button onClick={() => void statsQuery.refetch()}>重试</Button>
        </Empty>
      ) : null}
    </AppSideSheet>
  );
}
