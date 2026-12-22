import { MemberLink } from '../../components/MemberLink';

export default function FeaturesPage() {
  return (
    <section className="mc-features-section">
      <div className="mc-section-container">
        <div className="mc-section-header">
          <h1 className="mc-section-title">会员权益</h1>
        </div>
        <div className="mc-features-grid">
          <article className="mc-feature-card">
            <h2 className="mc-feature-title">等级权益</h2>
            <p className="mc-feature-desc">查看各会员等级的成长值要求和已配置的权益。</p>
            <MemberLink to="/levels">查看会员等级</MemberLink>
          </article>
          <article className="mc-feature-card">
            <h2 className="mc-feature-title">活动奖励</h2>
            <p className="mc-feature-desc">活动详情会说明参与条件、时间和奖品。</p>
            <MemberLink to="/promotions">查看正在进行的活动</MemberLink>
          </article>
        </div>
      </div>
    </section>
  );
}
