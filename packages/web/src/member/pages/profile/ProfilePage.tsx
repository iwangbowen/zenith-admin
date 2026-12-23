import { PasswordInput } from '@/components/PasswordInput';
import { useEffect, useState } from 'react';
import { Avatar, Button, Modal, PinCode, Toast } from '@douyinfe/semi-ui';
import type { MemberDeactivationResult } from '@zenith/shared/member';
import { Crown, LogOut, Palette, UserX } from 'lucide-react';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import { MemberPage } from '../../components/MemberPage';
import { ThemeColorPicker } from '../../components/ThemeColorPicker';
import { AnalyticsConsentSettings } from '../../components/AnalyticsConsentBanner';
import { useDeactivateAccount } from '../../hooks/queries';
import { useSmsCode } from '../../hooks/useSmsCode';
import { MemberLink } from '../../components/MemberLink';
import { useMemberNavigate } from '../../router';

const BLOCKER_LABELS: Record<MemberDeactivationResult['blockers'][number], string> = {
  wallet_balance: '钱包仍有余额或冻结款项',
  payment_in_flight: '支付或退款正在处理',
  auto_renewal: '自动续费协议尚未关闭',
};

export default function ProfilePage() {
  const navigate = useMemberNavigate();
  const { member, logout, refresh } = useMemberAuth();
  const deactivateMutation = useDeactivateAccount();
  const { send: sendSmsCode, counting: smsCountdown } = useSmsCode('reset');
  const [deactivateVisible, setDeactivateVisible] = useState(false);
  const [credential, setCredential] = useState('');

  useEffect(() => {
    if (!member) navigate('/login', { replace: true });
  }, [member, navigate]);

  if (!member) return null;

  const needPassword = !!member.hasPassword;
  const phone = member.phone;
  const result = deactivateMutation.data;
  const deactivationPending = result?.status === 'pending' || !!member.deactivationRequestedAt;

  const handleLogout = () => {
    Modal.confirm({
      title: '退出登录',
      content: '确定要退出当前账户吗？',
      okText: '退出',
      cancelText: '取消',
      onOk: () => {
        logout();
        navigate('/login', { replace: true });
      },
    });
  };

  const handleDeactivate = async () => {
    if (!credential.trim()) {
      Toast.warning(needPassword ? '请输入登录密码' : '请输入短信验证码');
      return;
    }
    try {
      const response = await deactivateMutation.mutateAsync({
        body: needPassword ? { password: credential } : { smsCode: credential },
      });
      setDeactivateVisible(false);
      setCredential('');
      if (response.status === 'closed') {
        Toast.success('账户已注销');
        logout();
        navigate('/', { replace: true });
      } else {
        Toast.success('注销申请已受理');
        await refresh();
      }
    } catch {
      // The request client displays the failure and the dialog stays open for retry.
    }
  };

  return (
    <MemberPage title="我的资料">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '20px 24px',
          background: '#fff',
          borderRadius: 12,
          border: '1px solid var(--m-border)',
          marginBottom: 16,
        }}
      >
        <Avatar size="large" src={member.avatar ?? undefined} style={{ background: 'var(--m-primary)', flexShrink: 0 }}>
          {member.nickname?.[0] ?? 'U'}
        </Avatar>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 4 }}>{member.nickname ?? '会员'}</div>
          <div style={{ fontSize: 13, color: 'var(--m-text-secondary)' }}>
            {member.phone ?? member.email ?? member.username ?? '—'}
          </div>
        </div>
        {member.levelName && (
          <span className="m-level-badge">
            <Crown size={11} />
            {member.levelName}
          </span>
        )}
      </div>

      <div
        style={{
          background: '#fff',
          borderRadius: 12,
          border: '1px solid var(--m-border)',
          padding: '20px 24px',
          marginBottom: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600, marginBottom: 16 }}>
          <Palette size={16} color="var(--m-primary)" />
          个性化设置
        </div>
        <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 10, color: 'var(--m-text)' }}>主题颜色</div>
        <ThemeColorPicker />
      </div>

      <AnalyticsConsentSettings />

      <Button type="danger" theme="light" icon={<LogOut size={15} />} onClick={handleLogout}>
        退出登录
      </Button>

      {/* 危险区：注销账户 */}
      <div
        style={{
          background: '#fff',
          borderRadius: 12,
          border: '1px solid rgba(250, 81, 81, 0.35)',
          padding: '18px 24px',
          marginTop: 20,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 15,
            fontWeight: 600,
            color: 'var(--m-danger, #fa5151)',
            marginBottom: 8,
          }}
        >
          <UserX size={16} />
          注销账户
        </div>
        <div style={{ fontSize: 13, color: 'var(--m-text-secondary)', marginBottom: 12, lineHeight: 1.6 }}>
          {deactivationPending
            ? '注销处理中。账户停止受理新业务，已受理的支付和退款将继续结算。'
            : '申请后将停止受理新业务。钱包结清、支付及退款处理完毕、自动续费关闭后，账户将注销。'}
        </div>
        {deactivationPending && !!result?.blockers.length && (
          <ul>
            {result.blockers.map((blocker) => (
              <li key={blocker}>
                {BLOCKER_LABELS[blocker]}
                {blocker === 'wallet_balance' && (
                  <>
                    {' '}
                    · <MemberLink to="/wallet">查看钱包</MemberLink>
                  </>
                )}
                {blocker === 'auto_renewal' && (
                  <>
                    {' '}
                    · <MemberLink to="/renewal">管理自动续费</MemberLink>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <Button
          type="danger"
          theme="borderless"
          onClick={() => {
            setCredential('');
            setDeactivateVisible(true);
          }}
        >
          {deactivationPending ? '重新检查注销进度' : '申请注销'}
        </Button>
      </div>

      <Modal
        title={deactivationPending ? '检查注销进度' : '确认申请注销'}
        visible={deactivateVisible}
        okText={deactivationPending ? '检查进度' : '确认申请'}
        okButtonProps={{
          type: 'danger',
          theme: 'solid',
          loading: deactivateMutation.isPending,
          disabled: !needPassword && !phone,
        }}
        onOk={() => void handleDeactivate()}
        onCancel={() => setDeactivateVisible(false)}
        closeOnEsc
      >
        <p style={{ marginBottom: 12, color: 'var(--m-text-secondary)', fontSize: 13 }}>
          请输入{needPassword ? '登录密码' : '短信验证码'}确认身份。
        </p>
        {needPassword ? (
          <PasswordInput placeholder="登录密码" value={credential} onChange={setCredential} />
        ) : phone ? (
          <>
            <PinCode count={6} value={credential} onChange={setCredential} />
            <Button theme="borderless" disabled={smsCountdown > 0} onClick={() => void sendSmsCode(phone)}>
              {smsCountdown > 0 ? `${smsCountdown} 秒后重发` : '发送短信验证码'}
            </Button>
          </>
        ) : (
          <p>账户未绑定手机号，请联系客服处理注销。</p>
        )}
      </Modal>
    </MemberPage>
  );
}
