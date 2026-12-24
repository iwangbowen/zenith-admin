import { useState } from 'react';
import { Button, Checkbox, SideSheet, Tag, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { listTableProps } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';
import { useMarketingParticipations, useRetryMarketingReward } from '@/hooks/queries/marketing-campaigns';
import { usePermission } from '@/hooks/usePermission';
import { MARKETING_GRANT_STATUS_LABELS } from '@zenith/shared/marketing';
import type { MarketingCampaign, MarketingParticipation } from '@zenith/shared/marketing';
import { dateTimeColumn, renderEllipsis, EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import EntityRefBadge from '@/components/entity-relations/EntityRefBadge';

interface MarketingRecordsDrawerProps {
  campaign: MarketingCampaign | null;
  onClose: () => void;
}

const GRANT_STATUS_COLORS = {
  none: 'grey',
  granted: 'green',
  failed: 'red',
  pending: 'blue',
  manual: 'orange',
} as const satisfies Record<MarketingParticipation['grantStatus'], string>;

export default function MarketingRecordsDrawer({ campaign, onClose }: MarketingRecordsDrawerProps) {
  const campaignId = campaign?.id ?? null;
  const [wonOnly, setWonOnly] = useState(false);
  const [scopedCampaignId, setScopedCampaignId] = useState<number | null>(campaignId);
  const { page, pageSize, buildPagination, resetPage } = usePagination({ resetKey: campaignId });
  if (scopedCampaignId !== campaignId) {
    setScopedCampaignId(campaignId);
    setWonOnly(false);
  }
  const recordsQuery = useMarketingParticipations(campaignId, { page, pageSize, wonOnly: wonOnly || undefined });
  const retryReward = useRetryMarketingReward();
  const { hasPermission } = usePermission();
  const canRetry = hasPermission('marketing:campaign:update');
  const canOpenMember = hasPermission('member:member:list');

  const columns: ColumnProps<MarketingParticipation>[] = [
    {
      title: '会员',
      width: 160,
      render: (_: unknown, r: MarketingParticipation) => (
        <EntityRefBadge
          entityRef={{ type: 'member.member', key: String(r.memberId) }}
          capabilities={{ view: true, open: canOpenMember }}
        >
          {r.memberNickname ?? `会员 #${r.memberId}`}
        </EntityRefBadge>
      ),
    },
    {
      title: '结果',
      width: 150,
      render: (_: unknown, r: MarketingParticipation) =>
        r.prizeId ? (
          <Tag color="light-blue" size="small">
            {r.prizeName}
          </Tag>
        ) : (
          <Tag color="grey" size="small">
            未中奖
          </Tag>
        ),
    },
    {
      title: '发放状态',
      dataIndex: 'grantStatus',
      width: 100,
      render: (v: MarketingParticipation['grantStatus'], r: MarketingParticipation) =>
        r.prizeId ? (
          <Tag color={GRANT_STATUS_COLORS[v]} size="small">
            {MARKETING_GRANT_STATUS_LABELS[v]}
          </Tag>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    { title: '备注', dataIndex: 'grantNote', width: 220, render: renderEllipsis },
    dateTimeColumn('参与时间', 'createdAt'),
    ...(canRetry
      ? [
          {
            title: '操作',
            width: 96,
            render: (_: unknown, record: MarketingParticipation) =>
              (record.grantStatus === 'failed' || record.grantStatus === 'pending') && (
                <Button
                  size="small"
                  loading={retryReward.isPending && retryReward.variables?.params.participationId === record.id}
                  disabled={retryReward.isPending}
                  onClick={() =>
                    retryReward.mutate(
                      { params: { campaignId: record.campaignId, participationId: record.id } },
                      {
                        onSuccess: (result) =>
                          result.grantStatus === 'granted'
                            ? Toast.success('奖励已发放')
                            : Toast.warning(result.grantNote ?? '奖励尚未发放'),
                      },
                    )
                  }
                >
                  重试发奖
                </Button>
              ),
          },
        ]
      : []),
  ];

  return (
    <SideSheet
      title={`参与记录${campaign ? ` · ${campaign.name}` : ''}`}
      visible={campaign !== null}
      onCancel={onClose}
      width={820}
      closeOnEsc
    >
      <div style={{ display: 'grid', gap: 12 }}>
        <Checkbox
          checked={wonOnly}
          onChange={(e) => {
            setWonOnly(Boolean(e.target.checked));
            resetPage();
          }}
        >
          只看中奖记录
        </Checkbox>
        <ConfigurableTable<MarketingParticipation>
          columns={columns}
          empty="暂无参与记录"
          {...listTableProps(recordsQuery, { pagination: buildPagination })}
        />
      </div>
    </SideSheet>
  );
}
