import { Button } from '@douyinfe/semi-ui';
import { Crown, Coins, Ticket, CalendarCheck, ChevronRight } from 'lucide-react';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import { usePublicLayoutContext } from '../../layouts/public-layout-context';
import { MemberLink } from '../../components/MemberLink';
import { useMemberNavigate } from '../../router';

const FEATURES = [
  { icon: Coins, title: '积分', desc: '查看积分余额和明细' },
  { icon: Ticket, title: '卡券', desc: '查看已领取的卡券和有效期' },
  { icon: CalendarCheck, title: '签到', desc: '查看签到日历和奖励规则' },
  { icon: Crown, title: '等级权益', desc: '查看当前等级、成长进度及权益' },
];

export default function LandingPage() {
  const navigate = useMemberNavigate();
  const { member } = useMemberAuth();
  const { openLogin, openRegister } = usePublicLayoutContext();

  return (
    <>
      {/* ── Hero ── */}
      <section className="mc-hero">
        <div className="mc-hero-content">
          <div className="mc-hero-icon">
            <Crown size={52} color="#ffd75e" />
          </div>
          <h1 className="mc-hero-title">会员中心</h1>
          <p className="mc-hero-sub">管理会员账户、积分和卡券，查看会员活动。</p>
          <div className="mc-hero-actions">
            {member ? (
              <Button
                size="large"
                theme="solid"
                icon={<ChevronRight size={16} />}
                iconPosition="right"
                onClick={() => navigate('/home')}
                style={{
                  background: 'rgba(255,255,255,0.15)',
                  border: '1px solid rgba(255,255,255,0.5)',
                  color: '#fff',
                }}
              >
                进入会员中心
              </Button>
            ) : (
              <>
                <Button
                  size="large"
                  theme="solid"
                  onClick={openRegister}
                  style={{ background: '#fff', color: 'var(--m-primary)', fontWeight: 600 }}
                >
                  注册会员
                </Button>
                <Button
                  size="large"
                  theme="borderless"
                  onClick={openLogin}
                  style={{ color: '#fff', border: '1px solid rgba(255,255,255,0.5)' }}
                >
                  已有账户？登录
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* ── Features Grid ── */}
      <section className="mc-features-section">
        <div className="mc-section-container">
          <div className="mc-section-header">
            <h2 className="mc-section-title">会员功能</h2>
          </div>
          <div className="mc-features-grid">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="mc-feature-card">
                  <div className="mc-feature-icon">
                    <Icon size={26} color="var(--m-primary)" />
                  </div>
                  <h3 className="mc-feature-title">{f.title}</h3>
                  <p className="mc-feature-desc">{f.desc}</p>
                </div>
              );
            })}
          </div>
          <div className="mc-campaign-entry">
            <MemberLink to="/promotions">查看优惠活动</MemberLink>
          </div>
        </div>
      </section>
    </>
  );
}
