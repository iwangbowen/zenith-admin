import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Space, Spin, Tag } from '@douyinfe/semi-ui';
import { MARKETING_CAMPAIGN_TYPE_LABELS, MARKETING_PRIZE_TYPE_LABELS } from '@zenith/shared/marketing';
import { formatDateTime } from '@/utils/date';
import { ApiError } from '@/lib/query';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import {
  invalidateMemberAward,
  useDrawMemberCampaign,
  useMemberCampaign,
  useMemberCampaignRecords,
} from '../../hooks/queries';
import { usePublicLayoutContext } from '../../layouts/public-layout-context';
import { MemberLink } from '../../components/MemberLink';

const AWARD_LABELS = {
  not_applicable: '未中奖',
  pending: '待发放',
  granted: '已发放',
  failed: '发放失败',
  manual: '待线下发放',
} as const;

function CampaignContent({ id }: Readonly<{ id: number }>) {
  const { member, loading } = useMemberAuth();
  const { openLogin } = usePublicLayoutContext();
  const queryClient = useQueryClient();
  const campaignQuery = useMemberCampaign(id, member?.id, !loading);
  const recordsQuery = useMemberCampaignRecords(id, member?.id);
  const draw = useDrawMemberCampaign();
  const campaign = campaignQuery.data;
  const records = recordsQuery.data;
  const pendingAwards = useRef<Set<number>>(new Set());
  const drawIntent = useRef<string | null>(null);

  useEffect(() => {
    if (!records) return;
    if (records.some((record) => record.awardStatus === 'granted' && pendingAwards.current.has(record.id))) {
      invalidateMemberAward(queryClient);
    }
    pendingAwards.current = new Set(
      records.filter((record) => record.awardStatus === 'pending').map((record) => record.id),
    );
  }, [records, queryClient]);

  if (campaignQuery.isPending)
    return (
      <div className="m-loading-wrap">
        <Spin size="large" />
      </div>
    );
  if (campaignQuery.isError || !campaign) {
    return (
      <div role="alert">
        <p>活动暂时无法查看</p>
        <Button onClick={() => void campaignQuery.refetch()}>重新加载</Button>
      </div>
    );
  }

  const recent = draw.data;
  const saved = recent && records?.find((record) => record.id === recent.participationId);
  const canDraw = campaign.active && campaign.eligible !== false && campaign.remainingTimes !== 0;
  const handleDraw = async () => {
    drawIntent.current ??= crypto.randomUUID();
    try {
      await draw.mutateAsync({ params: { id }, headers: { 'x-idempotency-key': drawIntent.current } });
      drawIntent.current = null;
    } catch (error) {
      // 请求结果不明确时保留请求标识，重试可回放同一次参与。
      if (error instanceof ApiError && error.code >= 400 && error.code < 500 && error.code !== 429) {
        drawIntent.current = null;
      }
      void campaignQuery.refetch();
      void recordsQuery.refetch();
    }
  };

  return (
    <>
      <h1>{campaign.name}</h1>
      <Space wrap>
        <Tag>{MARKETING_CAMPAIGN_TYPE_LABELS[campaign.type]}</Tag>
        <Tag color={campaign.active ? 'green' : 'grey'}>{campaign.active ? '进行中' : '活动当前不可参与'}</Tag>
      </Space>
      {campaign.description && <p className="mc-campaign-description">{campaign.description}</p>}
      <dl className="mc-campaign-facts">
        <div>
          <dt>开始时间</dt>
          <dd>{formatDateTime(campaign.startAt)}</dd>
        </div>
        <div>
          <dt>结束时间</dt>
          <dd>{formatDateTime(campaign.endAt)}</dd>
        </div>
        <div>
          <dt>每人总次数</dt>
          <dd>{campaign.perMemberLimit}</dd>
        </div>
        {campaign.dailyPerMemberLimit !== null && (
          <div>
            <dt>每日次数上限</dt>
            <dd>{campaign.dailyPerMemberLimit}</dd>
          </div>
        )}
        {member && campaign.remainingTimes !== null && (
          <div>
            <dt>剩余可参与次数</dt>
            <dd>{campaign.remainingTimes}</dd>
          </div>
        )}
      </dl>
      <h2>活动奖品</h2>
      {campaign.prizes.length > 0 ? (
        <ul className="mc-campaign-list">
          {campaign.prizes.map((prize) => (
            <li key={prize.id}>
              <Space wrap>
                {prize.name}
                <Tag>{MARKETING_PRIZE_TYPE_LABELS[prize.prizeType]}</Tag>
              </Space>
            </li>
          ))}
        </ul>
      ) : (
        <p>暂无奖品信息</p>
      )}
      {member ? (
        <>
          <Button
            theme="solid"
            loading={draw.isPending}
            disabled={!canDraw || campaignQuery.isFetching}
            onClick={() => void handleDraw()}
          >
            参与抽奖
          </Button>
          {campaign.active && !canDraw && <p>当前没有可用的参与次数，或不符合参与条件。</p>}
          {recent && (
            <p role="status">
              {recent.won
                ? `抽中 ${recent.prizeName ?? '奖品'} · ${AWARD_LABELS[saved?.awardStatus ?? recent.awardStatus]}`
                : '本次未中奖'}
            </p>
          )}
          <div className="mc-campaign-records">
            <Space wrap>
              <h2>我的参与记录</h2>
              <Button theme="borderless" loading={recordsQuery.isFetching} onClick={() => void recordsQuery.refetch()}>
                刷新记录
              </Button>
            </Space>
            {recordsQuery.isError && <p role="alert">参与记录暂时无法加载</p>}
            {recordsQuery.isPending && <Spin size="small" />}
            {records?.length === 0 && !recordsQuery.isError && <p>暂无参与记录</p>}
            {!!records?.length && (
              <ul className="mc-campaign-list">
                {records.map((record) => (
                  <li key={record.id}>
                    <Space wrap>
                      <time>{formatDateTime(record.createdAt)}</time>
                      {record.prizeName && <span>{record.prizeName}</span>}
                      <Tag>{AWARD_LABELS[record.awardStatus]}</Tag>
                    </Space>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : (
        campaign.active && (
          <Button theme="solid" onClick={openLogin}>
            登录后参与
          </Button>
        )
      )}
    </>
  );
}

export default function PromotionDetailPage({ id: idParam }: Readonly<{ id: string }>) {
  const id = Number(idParam);
  const validId = /^[1-9]\d*$/.test(idParam) && Number.isSafeInteger(id);
  const { member } = useMemberAuth();
  return (
    <section className="mc-features-section">
      <div className="mc-section-container">
        <MemberLink to="/promotions">返回优惠活动</MemberLink>
        {validId ? (
          <CampaignContent key={`${id}-${member?.id ?? 'guest'}`} id={id} />
        ) : (
          <p role="alert">活动编号无效</p>
        )}
      </div>
    </section>
  );
}
