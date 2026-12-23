import { MemberLink } from '../../components/MemberLink';
import { Button, Spin, Tag } from '@douyinfe/semi-ui';
import { MARKETING_CAMPAIGN_TYPE_LABELS } from '@zenith/shared/marketing';
import { ListPagination } from '@/components/ListPagination';
import { usePagination } from '@/hooks/usePagination';
import { formatDateTime } from '@/utils/date';
import { useMemberCampaigns } from '../../hooks/queries';
import { useMemberAuth } from '../../hooks/useMemberAuth';

export default function PromotionsPage() {
  const { member, loading } = useMemberAuth();
  const { page, pageSize, buildPagination } = usePagination({ pageSize: 10, resetKey: member?.id });
  const campaignsQuery = useMemberCampaigns({ page, pageSize }, member?.id, !loading);
  const campaigns = campaignsQuery.data?.list ?? [];
  const pagination = buildPagination(campaignsQuery.data?.total ?? 0);

  return (
    <section className="mc-features-section">
      <div className="mc-section-container">
        <div className="mc-section-header">
          <h1 className="mc-section-title">优惠活动</h1>
        </div>
        {campaignsQuery.isPending ? (
          <div className="m-loading-wrap">
            <Spin size="large" />
          </div>
        ) : campaignsQuery.isError ? (
          <div className="mc-section-header" role="alert">
            <p className="mc-section-sub">活动暂时无法加载</p>
            <Button onClick={() => void campaignsQuery.refetch()}>重新加载</Button>
          </div>
        ) : campaigns.length === 0 ? (
          <p className="mc-section-sub" role="status">
            暂无进行中的活动
          </p>
        ) : (
          <>
            <div className="mc-features-grid">
              {campaigns.map((campaign) => (
                <article className="mc-feature-card mc-campaign-card" key={campaign.id}>
                  <Tag>{MARKETING_CAMPAIGN_TYPE_LABELS[campaign.type]}</Tag>
                  <h2 className="mc-feature-title">
                    <MemberLink to={`/promotions/${campaign.id}`}>{campaign.name}</MemberLink>
                  </h2>
                  <p className="mc-feature-desc">活动结束时间 {formatDateTime(campaign.endAt)}</p>
                </article>
              ))}
            </div>
            {pagination.total > pageSize && <ListPagination pagination={pagination} />}
          </>
        )}
      </div>
    </section>
  );
}
