import { lazy, Suspense, useEffect, useState } from 'react';
import { Outlet } from '@tanstack/react-router';
import { Avatar, Button, Dropdown } from '@douyinfe/semi-ui';
import { Crown, House, Coins, Wallet, Ticket, LogOut } from 'lucide-react';
import { useMemberAuth } from '../hooks/useMemberAuth';
import { isPublicMemberTarget, memberReturnFromSearch } from '../utils/member-auth-return';
import { usePageLocation } from '@/lib/page-route-context';
import { useMemberNavigate } from '../router';
import { MemberPublicLayoutContext, type PublicOutletContext } from './public-layout-context';

export type { PublicOutletContext } from './public-layout-context';

const AuthModal = lazy(() =>
  import('../components/AuthModal').then((module) => ({
    default: module.AuthModal,
  })),
);

// oxlint-disable-next-line react/only-export-components
export const PUBLIC_NAV = [
  { to: '/features', label: '会员权益' },
  { to: '/levels', label: '等级体系' },
  { to: '/promotions', label: '优惠活动' },
  { to: '/about', label: '关于' },
] as const;

export default function PublicLayout() {
  const navigate = useMemberNavigate();
  const location = usePageLocation();
  const { member, loading, logout } = useMemberAuth();
  const [modalTab, setModalTab] = useState<'login' | 'register' | null>(null);
  const routeTab = location.pathname === '/login' ? 'login' : location.pathname === '/register' ? 'register' : null;
  const returnTo = routeTab ? memberReturnFromSearch(location.search) : null;
  const authTab = routeTab ?? modalTab;
  const openLogin = () => setModalTab('login');
  const openRegister = () => setModalTab('register');

  useEffect(() => {
    if (routeTab && member) navigate(returnTo ?? '/home', { replace: true });
  }, [routeTab, member, returnTo, navigate]);

  const closeAuth = () => {
    setModalTab(null);
    if (routeTab) navigate(returnTo && isPublicMemberTarget(returnTo) ? returnTo : '/', { replace: true });
  };

  if (routeTab && member) return null;

  const avatarMenu = (
    <Dropdown.Menu>
      <Dropdown.Title>欢迎，{member?.nickname ?? '会员'}</Dropdown.Title>
      <Dropdown.Item icon={<House size={14} />} onClick={() => navigate('/home')}>
        会员概览
      </Dropdown.Item>
      <Dropdown.Item icon={<Coins size={14} />} onClick={() => navigate('/points')}>
        我的积分
      </Dropdown.Item>
      <Dropdown.Item icon={<Wallet size={14} />} onClick={() => navigate('/wallet')}>
        我的钱包
      </Dropdown.Item>
      <Dropdown.Item icon={<Ticket size={14} />} onClick={() => navigate('/coupons')}>
        我的卡券
      </Dropdown.Item>
      <Dropdown.Divider />
      <Dropdown.Item icon={<LogOut size={14} />} type="danger" onClick={() => logout()}>
        退出登录
      </Dropdown.Item>
    </Dropdown.Menu>
  );

  return (
    <div className="mc-landing">
      <header className="mc-landing-header">
        <div
          className="mc-landing-logo"
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
          onClick={() => navigate('/')}
          onKeyDown={(e) => e.key === 'Enter' && navigate('/')}
        >
          <Crown size={20} color="var(--m-primary)" />
          <span>会员中心</span>
        </div>

        <nav className="mc-landing-nav">
          {PUBLIC_NAV.map((link) => (
            <button
              key={link.to}
              type="button"
              className={`mc-landing-nav-link${location.pathname === link.to || location.pathname.startsWith(`${link.to}/`) ? ' active' : ''}`}
              onClick={() => navigate(link.to)}
            >
              {link.label}
            </button>
          ))}
        </nav>

        <div className="mc-landing-actions">
          {member ? (
            <Dropdown render={avatarMenu} position="bottomRight" trigger="click">
              <div className="mc-landing-avatar">
                <Avatar
                  size="small"
                  src={member.avatar ?? undefined}
                  style={{ background: 'var(--m-primary)', flexShrink: 0 }}
                >
                  {member.nickname?.[0] ?? 'U'}
                </Avatar>
                <span className="mc-landing-avatar-name">{member.nickname ?? '会员'}</span>
                {member.levelName && (
                  <span className="mc-member-level" style={{ fontSize: 11 }}>
                    {member.levelName}
                  </span>
                )}
              </div>
            </Dropdown>
          ) : (
            <>
              <Button theme="borderless" onClick={openLogin}>
                登录
              </Button>
              <Button theme="solid" onClick={openRegister} style={{ background: 'var(--m-primary)' }}>
                免费注册
              </Button>
            </>
          )}
        </div>
      </header>

      <MemberPublicLayoutContext.Provider value={{ openLogin, openRegister } satisfies PublicOutletContext}>
        <Outlet />
      </MemberPublicLayoutContext.Provider>

      <footer className="mc-landing-footer" id="about-footer">
        <div className="mc-landing-logo">
          <Crown size={15} color="var(--m-primary)" />
          <span>会员中心</span>
        </div>
        <div className="mc-footer-links">
          {PUBLIC_NAV.map((link) => (
            <a key={link.to} onClick={() => navigate(link.to)} style={{ cursor: 'pointer' }}>
              {link.label}
            </a>
          ))}
        </div>
        <span>© 2026 会员中心. All rights reserved.</span>
      </footer>

      {authTab && !member && !loading && (
        <Suspense fallback={null}>
          <AuthModal
            visible
            onClose={closeAuth}
            onSuccess={() => setModalTab(null)}
            defaultTab={authTab}
            returnTo={returnTo}
          />
        </Suspense>
      )}
    </div>
  );
}
