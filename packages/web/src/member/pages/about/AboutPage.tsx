import { MemberLink } from '../../components/MemberLink';

export default function AboutPage() {
  return (
    <section className="mc-features-section">
      <div className="mc-section-container">
        <div className="mc-section-header">
          <h1 className="mc-section-title">关于会员中心</h1>
          <p className="mc-section-sub">会员中心提供账户管理、积分、卡券、签到和活动服务。</p>
        </div>
        <div className="mc-features-grid">
          <article className="mc-feature-card">
            <h2 className="mc-feature-title">管理账户</h2>
            <p className="mc-feature-desc">在个人设置中维护资料、修改密码、查看登录历史或注销账户。</p>
            <MemberLink to="/profile">前往个人设置</MemberLink>
          </article>
          <article className="mc-feature-card">
            <h2 className="mc-feature-title">找回密码</h2>
            <p className="mc-feature-desc">手机号已绑定的会员可以用手机验证码重置密码。</p>
            <MemberLink to="/forgot-password">重置密码</MemberLink>
          </article>
        </div>
      </div>
    </section>
  );
}
